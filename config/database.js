const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const isVercel = !!process.env.VERCEL;
const isSupabaseDriver = process.env.DB_DRIVER === 'supabase';

let db = null;

function initDatabase() {
  if (!db) return;

  // Criação exclusiva das tabelas de Produtos (Inventário) e Movimentações
  db.exec(`
    CREATE TABLE IF NOT EXISTS produtos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT UNIQUE,
      nome TEXT,
      categoria TEXT DEFAULT 'Geral',
      marca TEXT,
      unidade_medida TEXT DEFAULT 'UN',
      quantidade INTEGER NOT NULL DEFAULT 0,
      estoque_minimo INTEGER NOT NULL DEFAULT 0,
      preco_unitario REAL DEFAULT 0.0,
      localizacao TEXT,
      tamanho TEXT,
      cor TEXT,
      peso TEXT,
      numero_serie TEXT,
      ca TEXT,
      patrimonio TEXT,
      tag TEXT,
      observacao TEXT,
      condicao TEXT DEFAULT 'NOVO',
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      atualizado_em DATETIME DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS movimentacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      produto_id INTEGER NOT NULL,
      colaborador_id INTEGER,
      tipo TEXT NOT NULL CHECK(tipo IN ('ENTRADA', 'SAIDA', 'EMPRESTIMO', 'DEVOLUCAO', 'TROCA')),
      quantidade INTEGER NOT NULL CHECK(quantidade > 0),
      motivo TEXT,
      responsavel TEXT,
      documento_ref TEXT,
      colaborador TEXT,
      status_emprestimo TEXT,
      data_devolucao DATETIME,
      movimentacao_origem_id INTEGER,
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE CASCADE,
      FOREIGN KEY (colaborador_id) REFERENCES colaboradores(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS colaboradores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      matricula TEXT UNIQUE,
      cargo TEXT,
      departamento TEXT,
      email TEXT,
      telefone TEXT,
      tipo_perfil TEXT NOT NULL DEFAULT 'TECNICO' CHECK(tipo_perfil IN ('TECNICO', 'SISTEMA')),
      nivel_acesso TEXT NOT NULL DEFAULT 'SOLICITANTE' CHECK(nivel_acesso IN ('SOLICITANTE', 'ADMIN', 'ALMOXARIFE', 'OPERADOR_FICHAS', 'VISUALIZADOR')),
      status TEXT NOT NULL DEFAULT 'ATIVO' CHECK(status IN ('ATIVO', 'INATIVO')),
      login TEXT UNIQUE,
      senha_hash TEXT,
      observacoes TEXT,
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      atualizado_em DATETIME DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS requisicoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo TEXT UNIQUE,
      produto_id INTEGER NOT NULL,
      colaborador_id INTEGER,
      colaborador_nome TEXT NOT NULL,
      solicitante_nome TEXT NOT NULL,
      solicitante_id INTEGER,
      tipo_operacao TEXT NOT NULL DEFAULT 'SAIDA' CHECK(tipo_operacao IN ('SAIDA', 'EMPRESTIMO', 'TROCA')),
      quantidade INTEGER NOT NULL DEFAULT 1 CHECK(quantidade > 0),
      status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK(status IN ('PENDENTE', 'APROVADA', 'RECUSADA', 'CANCELADA')),
      motivo TEXT,
      documento_ref TEXT,
      almoxarife_responsavel TEXT,
      motivo_recusa TEXT,
      movimentacao_id INTEGER,
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      respondido_em DATETIME,
      FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE CASCADE,
      FOREIGN KEY (colaborador_id) REFERENCES colaboradores(id) ON DELETE SET NULL,
      FOREIGN KEY (movimentacao_id) REFERENCES movimentacoes(id) ON DELETE SET NULL
    );
  `);

  // Migração segura para atualizar constraint e colunas de movimentações
  const movSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'movimentacoes'").get()?.sql || '';
  if (movSql && !movSql.includes('EMPRESTIMO')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE movimentacoes_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        produto_id INTEGER NOT NULL,
        tipo TEXT NOT NULL CHECK(tipo IN ('ENTRADA', 'SAIDA', 'EMPRESTIMO', 'DEVOLUCAO', 'TROCA')),
        quantidade INTEGER NOT NULL CHECK(quantidade > 0),
        motivo TEXT,
        responsavel TEXT,
        documento_ref TEXT,
        colaborador TEXT,
        status_emprestimo TEXT,
        data_devolucao DATETIME,
        movimentacao_origem_id INTEGER,
        criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE CASCADE
      );
      INSERT INTO movimentacoes_new (id, produto_id, tipo, quantidade, motivo, responsavel, documento_ref, criado_em)
      SELECT id, produto_id, tipo, quantidade, motivo, responsavel, documento_ref, criado_em FROM movimentacoes;
      DROP TABLE movimentacoes;
      ALTER TABLE movimentacoes_new RENAME TO movimentacoes;
      PRAGMA foreign_keys = ON;
    `);
  }

  // Garante colunas de movimentações caso tabela já tenha sido criada sem elas
  const colsMovExistentes = db.prepare('PRAGMA table_info(movimentacoes)').all().map(c => c.name);
  const colunasMovNecessarias = [
    { nome: 'colaborador', tipo: 'TEXT' },
    { nome: 'colaborador_id', tipo: 'INTEGER' },
    { nome: 'status_emprestimo', tipo: 'TEXT' },
    { nome: 'data_devolucao', tipo: 'DATETIME' },
    { nome: 'movimentacao_origem_id', tipo: 'INTEGER' }
  ];
  colunasMovNecessarias.forEach(col => {
    if (!colsMovExistentes.includes(col.nome)) {
      db.exec(`ALTER TABLE movimentacoes ADD COLUMN ${col.nome} ${col.tipo}`);
    }
  });

  // Migração segura para adicionar novas colunas caso o banco já exista
  const colunasNecessarias = [
    { nome: 'marca', tipo: 'TEXT' },
    { nome: 'tamanho', tipo: 'TEXT' },
    { nome: 'cor', tipo: 'TEXT' },
    { nome: 'peso', tipo: 'TEXT' },
    { nome: 'numero_serie', tipo: 'TEXT' },
    { nome: 'ca', tipo: 'TEXT' },
    { nome: 'patrimonio', tipo: 'TEXT' },
    { nome: 'tag', tipo: 'TEXT' },
    { nome: 'observacao', tipo: 'TEXT' },
    { nome: 'condicao', tipo: "TEXT DEFAULT 'NOVO'" }
  ];

  const colsExistentes = db.prepare('PRAGMA table_info(produtos)').all().map(c => c.name);
  colunasNecessarias.forEach(col => {
    if (!colsExistentes.includes(col.nome)) {
      db.exec(`ALTER TABLE produtos ADD COLUMN ${col.nome} ${col.tipo}`);
    }
  });

  // Unifica automaticamente variações duplicadas de categoria ("EPI/Segurança" -> "EPI / Segurança")
  db.prepare(`
    UPDATE produtos
    SET categoria = 'EPI / Segurança'
    WHERE REPLACE(LOWER(TRIM(categoria)), ' ', '') IN ('epi/segurança', 'epi/seguranca')
      AND categoria != 'EPI / Segurança'
  `).run();

  // Migração segura de colunas na tabela de colaboradores (login, senha_hash e assinaturas digitais da ficha)
  const colsColabExistentes = db.prepare('PRAGMA table_info(colaboradores)').all().map(c => c.name);
  const colunasColabNecessarias = [
    { nome: 'login', tipo: 'TEXT' },
    { nome: 'senha_hash', tipo: 'TEXT' },
    { nome: 'cpf_rg', tipo: 'TEXT' },
    { nome: 'assinatura_colaborador', tipo: 'TEXT' },
    { nome: 'assinatura_colaborador_em', tipo: 'DATETIME' },
    { nome: 'assinatura_responsavel', tipo: 'TEXT' },
    { nome: 'assinatura_responsavel_nome', tipo: 'TEXT' },
    { nome: 'assinatura_responsavel_em', tipo: 'DATETIME' }
  ];
  colunasColabNecessarias.forEach(col => {
    if (!colsColabExistentes.includes(col.nome)) {
      db.exec(`ALTER TABLE colaboradores ADD COLUMN ${col.nome} ${col.tipo}`);
    }
  });

  // Migração segura para atualizar CHECK de nivel_acesso em colaboradores (adiciona OPERADOR_FICHAS)
  const colabSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'colaboradores'").get()?.sql || '';
  if (colabSql && !colabSql.includes('OPERADOR_FICHAS')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE colaboradores_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        matricula TEXT UNIQUE,
        cargo TEXT,
        departamento TEXT,
        email TEXT,
        telefone TEXT,
        tipo_perfil TEXT NOT NULL DEFAULT 'TECNICO' CHECK(tipo_perfil IN ('TECNICO', 'SISTEMA')),
        nivel_acesso TEXT NOT NULL DEFAULT 'SOLICITANTE' CHECK(nivel_acesso IN ('SOLICITANTE', 'ADMIN', 'ALMOXARIFE', 'OPERADOR_FICHAS', 'VISUALIZADOR')),
        status TEXT NOT NULL DEFAULT 'ATIVO' CHECK(status IN ('ATIVO', 'INATIVO')),
        login TEXT UNIQUE,
        senha_hash TEXT,
        observacoes TEXT,
        criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
        atualizado_em DATETIME DEFAULT (datetime('now', 'localtime'))
      );
      INSERT INTO colaboradores_new (
        id, nome, matricula, cargo, departamento, email, telefone,
        tipo_perfil, nivel_acesso, status, login, senha_hash, observacoes, criado_em, atualizado_em
      )
      SELECT
        id, nome, matricula, cargo, departamento, email, telefone,
        tipo_perfil, nivel_acesso, status, login, senha_hash, observacoes, criado_em, atualizado_em
      FROM colaboradores;
      DROP TABLE colaboradores;
      ALTER TABLE colaboradores_new RENAME TO colaboradores;
      PRAGMA foreign_keys = ON;
    `);
  }

  // =========================================================================
  // MULTI-OBRAS E MULTI-ALMOXARIFADOS (Canteiros de Obra)
  // =========================================================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS obras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo TEXT UNIQUE NOT NULL,
      nome TEXT NOT NULL,
      cidade_uf TEXT,
      responsavel TEXT,
      status TEXT NOT NULL DEFAULT 'ATIVA' CHECK(status IN ('ATIVA', 'INATIVA', 'ENCERRADA')),
      observacoes TEXT,
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      atualizado_em DATETIME DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS almoxarifados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      obra_id INTEGER NOT NULL,
      codigo TEXT NOT NULL,
      nome TEXT NOT NULL,
      responsavel TEXT,
      localizacao TEXT,
      status TEXT NOT NULL DEFAULT 'ATIVO' CHECK(status IN ('ATIVO', 'INATIVO')),
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      atualizado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (obra_id) REFERENCES obras(id) ON DELETE CASCADE,
      UNIQUE(obra_id, codigo)
    );

    CREATE TABLE IF NOT EXISTS requisicoes_compra (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      numero TEXT UNIQUE NOT NULL,
      data_solicitacao TEXT NOT NULL,
      solicitante TEXT NOT NULL,
      solicitante_id INTEGER,
      setor TEXT DEFAULT 'Campo / Obra',
      centro_custo TEXT,
      prioridade TEXT NOT NULL DEFAULT 'NORMAL' CHECK(prioridade IN ('BAIXA', 'NORMAL', 'ALTA', 'URGENTE')),
      status TEXT NOT NULL DEFAULT 'ENVIADA' CHECK(status IN ('RASCUNHO', 'ENVIADA', 'APROVADA', 'COMPRADA', 'RECEBIDA_PARCIAL', 'RECEBIDA', 'CANCELADA')),
      numero_pedido_erp TEXT,
      fornecedor TEXT,
      email_destino TEXT,
      observacoes TEXT,
      obra_id INTEGER,
      almoxarifado_id INTEGER,
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      atualizado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (obra_id) REFERENCES obras(id) ON DELETE SET NULL,
      FOREIGN KEY (almoxarifado_id) REFERENCES almoxarifados(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS requisicoes_compra_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requisicao_compra_id INTEGER NOT NULL,
      produto_id INTEGER,
      codigo_item TEXT,
      descricao TEXT NOT NULL,
      unidade TEXT DEFAULT 'UN',
      quantidade_solicitada REAL NOT NULL DEFAULT 1,
      quantidade_estoque REAL NOT NULL DEFAULT 0,
      quantidade_recebida REAL NOT NULL DEFAULT 0,
      justificativa TEXT,
      ordem INTEGER DEFAULT 0,
      FOREIGN KEY (requisicao_compra_id) REFERENCES requisicoes_compra(id) ON DELETE CASCADE,
      FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS transferencias_lote (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      numero TEXT UNIQUE NOT NULL,
      data_envio TEXT NOT NULL,
      tipo_destino TEXT NOT NULL DEFAULT 'INTERNO' CHECK(tipo_destino IN ('INTERNO', 'EXTERNO')),
      obra_origem_id INTEGER,
      almoxarifado_origem_id INTEGER,
      origem_nome TEXT,
      obra_destino_id INTEGER,
      almoxarifado_destino_id INTEGER,
      destino_nome TEXT NOT NULL,
      responsavel_envio TEXT NOT NULL,
      responsavel_recebimento TEXT,
      motorista TEXT,
      veiculo_placa TEXT,
      nota_fiscal TEXT,
      status TEXT NOT NULL DEFAULT 'EM_TRANSITO' CHECK(status IN ('RASCUNHO', 'EM_TRANSITO', 'RECEBIDO', 'RECEBIDO_COM_DIVERGENCIA', 'CANCELADO')),
      estoque_movimentado INTEGER NOT NULL DEFAULT 0,
      estoque_destino_movimentado INTEGER NOT NULL DEFAULT 0,
      conferido_por TEXT,
      observacao_recebimento TEXT,
      data_recebimento DATETIME,
      observacoes TEXT,
      criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      atualizado_em DATETIME DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (obra_origem_id) REFERENCES obras(id) ON DELETE SET NULL,
      FOREIGN KEY (almoxarifado_origem_id) REFERENCES almoxarifados(id) ON DELETE SET NULL,
      FOREIGN KEY (obra_destino_id) REFERENCES obras(id) ON DELETE SET NULL,
      FOREIGN KEY (almoxarifado_destino_id) REFERENCES almoxarifados(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS transferencias_lote_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transferencia_id INTEGER NOT NULL,
      produto_id INTEGER,
      codigo_item TEXT,
      descricao TEXT NOT NULL,
      unidade TEXT DEFAULT 'UN',
      tag_patrimonio TEXT,
      condicao TEXT DEFAULT 'BOM',
      quantidade REAL NOT NULL DEFAULT 1,
      saldo_origem_antes REAL DEFAULT 0,
      quantidade_recebida REAL,
      observacao_recebimento TEXT,
      observacao TEXT,
      ordem INTEGER DEFAULT 0,
      FOREIGN KEY (transferencia_id) REFERENCES transferencias_lote(id) ON DELETE CASCADE,
      FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE SET NULL
    );
  `);

  // Garante novas colunas de conferência em bancos SQLite já criados anteriormente
  try {
    const colsTrf = db.prepare('PRAGMA table_info(transferencias_lote)').all().map(c => c.name);
    if (colsTrf.length > 0) {
      if (!colsTrf.includes('estoque_destino_movimentado')) db.exec('ALTER TABLE transferencias_lote ADD COLUMN estoque_destino_movimentado INTEGER NOT NULL DEFAULT 0');
      if (!colsTrf.includes('conferido_por')) db.exec('ALTER TABLE transferencias_lote ADD COLUMN conferido_por TEXT');
      if (!colsTrf.includes('observacao_recebimento')) db.exec('ALTER TABLE transferencias_lote ADD COLUMN observacao_recebimento TEXT');
    }
    const colsTrfIt = db.prepare('PRAGMA table_info(transferencias_lote_itens)').all().map(c => c.name);
    if (colsTrfIt.length > 0) {
      if (!colsTrfIt.includes('quantidade_recebida')) db.exec('ALTER TABLE transferencias_lote_itens ADD COLUMN quantidade_recebida REAL');
      if (!colsTrfIt.includes('observacao_recebimento')) db.exec('ALTER TABLE transferencias_lote_itens ADD COLUMN observacao_recebimento TEXT');
    }
  } catch (_) {}

  // Garante existência da Obra 1 e Almoxarifado 1 padrão para dados existentes
  let obraPadrao = db.prepare('SELECT id FROM obras ORDER BY id ASC LIMIT 1').get();
  if (!obraPadrao) {
    const infoObra = db.prepare(`
      INSERT INTO obras (codigo, nome, cidade_uf, responsavel, status, observacoes)
      VALUES ('OBR-001', 'Obra Principal', 'Matriz / Canteiro Inicial', 'Jozivam Silva', 'ATIVA', 'Obra inicial criada automaticamente')
    `).run();
    obraPadrao = { id: infoObra.lastInsertRowid };
  }

  let almoxPadrao = db.prepare('SELECT id FROM almoxarifados WHERE obra_id = ? ORDER BY id ASC LIMIT 1').get(obraPadrao.id);
  if (!almoxPadrao) {
    const infoAlmox = db.prepare(`
      INSERT INTO almoxarifados (obra_id, codigo, nome, responsavel, localizacao, status)
      VALUES (?, 'ALM-001', 'Almoxarifado Central', 'Jozivam Silva', 'Canteiro Principal', 'ATIVO')
    `).run(obraPadrao.id);
    almoxPadrao = { id: infoAlmox.lastInsertRowid };
  }

  // Adiciona colunas obra_id / almoxarifado_id em produtos, movimentacoes, colaboradores e requisicoes
  const tabelasComObra = ['produtos', 'movimentacoes', 'colaboradores', 'requisicoes'];
  tabelasComObra.forEach((tabela) => {
    const existe = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabela);
    if (!existe) return;
    const cols = db.prepare(`PRAGMA table_info(${tabela})`).all().map(c => c.name);
    if (!cols.includes('obra_id')) {
      db.exec(`ALTER TABLE ${tabela} ADD COLUMN obra_id INTEGER`);
    }
    if (!cols.includes('almoxarifado_id')) {
      db.exec(`ALTER TABLE ${tabela} ADD COLUMN almoxarifado_id INTEGER`);
    }
  });

  // Permite o mesmo SKU existir em almoxarifados/obras diferentes (UNIQUE(sku, almoxarifado_id))
  const prodSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'produtos'").get()?.sql || '';
  if (prodSql && /sku\s+TEXT\s+UNIQUE/i.test(prodSql)) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE produtos_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sku TEXT,
        nome TEXT,
        categoria TEXT DEFAULT 'Geral',
        marca TEXT,
        unidade_medida TEXT DEFAULT 'UN',
        quantidade INTEGER NOT NULL DEFAULT 0,
        estoque_minimo INTEGER NOT NULL DEFAULT 0,
        preco_unitario REAL DEFAULT 0.0,
        localizacao TEXT,
        tamanho TEXT,
        cor TEXT,
        peso TEXT,
        numero_serie TEXT,
        ca TEXT,
        patrimonio TEXT,
        tag TEXT,
        observacao TEXT,
        condicao TEXT DEFAULT 'NOVO',
        obra_id INTEGER,
        almoxarifado_id INTEGER,
        criado_em DATETIME DEFAULT (datetime('now', 'localtime')),
        atualizado_em DATETIME DEFAULT (datetime('now', 'localtime')),
        UNIQUE(sku, almoxarifado_id)
      );
      INSERT INTO produtos_new (
        id, sku, nome, categoria, marca, unidade_medida, quantidade, estoque_minimo,
        preco_unitario, localizacao, tamanho, cor, peso, numero_serie, ca, patrimonio,
        tag, observacao, condicao, obra_id, almoxarifado_id, criado_em, atualizado_em
      )
      SELECT
        id, sku, nome, categoria, marca, unidade_medida, quantidade, estoque_minimo,
        preco_unitario, localizacao, tamanho, cor, peso, numero_serie, ca, patrimonio,
        tag, observacao, condicao,
        COALESCE(obra_id, ${obraPadrao.id}),
        COALESCE(almoxarifado_id, ${almoxPadrao.id}),
        criado_em, atualizado_em
      FROM produtos;
      DROP TABLE produtos;
      ALTER TABLE produtos_new RENAME TO produtos;
      PRAGMA foreign_keys = ON;
    `);
  }

  // Backfill seguro para produtos, movimentações e requisições sem obra/almoxarifado definidos
  db.prepare('UPDATE produtos SET obra_id = COALESCE(obra_id, ?), almoxarifado_id = COALESCE(almoxarifado_id, ?) WHERE obra_id IS NULL OR almoxarifado_id IS NULL')
    .run(obraPadrao.id, almoxPadrao.id);
  db.prepare(`
    UPDATE movimentacoes
    SET
      obra_id = COALESCE(obra_id, (SELECT p.obra_id FROM produtos p WHERE p.id = movimentacoes.produto_id), ?),
      almoxarifado_id = COALESCE(almoxarifado_id, (SELECT p.almoxarifado_id FROM produtos p WHERE p.id = movimentacoes.produto_id), ?)
    WHERE obra_id IS NULL OR almoxarifado_id IS NULL
  `).run(obraPadrao.id, almoxPadrao.id);

  const reqExiste = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'requisicoes'").get();
  if (reqExiste) {
    db.prepare(`
      UPDATE requisicoes
      SET
        obra_id = COALESCE(obra_id, (SELECT p.obra_id FROM produtos p WHERE p.id = requisicoes.produto_id), ?),
        almoxarifado_id = COALESCE(almoxarifado_id, (SELECT p.almoxarifado_id FROM produtos p WHERE p.id = requisicoes.produto_id), ?)
      WHERE obra_id IS NULL OR almoxarifado_id IS NULL
    `).run(obraPadrao.id, almoxPadrao.id);
  }

  // Garante que o administrador Jozivam Silva exista se a tabela de colaboradores estiver vazia
  const countColab = db.prepare('SELECT COUNT(*) as total FROM colaboradores').get();
  if (countColab.total === 0) {
    seedColaboradores();
  } else {
    // Garante que o administrador tenha login e senha_hash definidos
    const admin = db.prepare("SELECT * FROM colaboradores WHERE matricula = 'ALM-001' OR email LIKE 'jozivam%'").get();
    if (admin && (!admin.login || !admin.senha_hash)) {
      const senhaPadraoHash = bcrypt.hashSync('123456', 10);
      db.prepare("UPDATE colaboradores SET login = COALESCE(login, 'jozivam'), senha_hash = COALESCE(senha_hash, ?) WHERE id = ?").run(senhaPadraoHash, admin.id);
    }
  }
}

function seedColaboradores() {
  if (!db) return;

  const senhaPadraoHash = bcrypt.hashSync('123456', 10);

  const seedColabs = [
    {
      nome: 'Jozivam Silva',
      matricula: 'ALM-001',
      cargo: 'Gestor de Almoxarifado',
      departamento: 'Almoxarifado & Logística',
      email: 'jozivam.silva@empresa.com',
      telefone: '(11) 98765-4321',
      tipo_perfil: 'SISTEMA',
      nivel_acesso: 'ADMIN',
      status: 'ATIVO',
      login: 'jozivam',
      senha_hash: senhaPadraoHash,
      observacoes: 'Administrador geral do sistema de almoxarifado'
    }
  ];

  const insertColab = db.prepare(`
    INSERT INTO colaboradores (
      nome, matricula, cargo, departamento, email, telefone,
      tipo_perfil, nivel_acesso, status, login, senha_hash, observacoes
    ) VALUES (
      @nome, @matricula, @cargo, @departamento, @email, @telefone,
      @tipo_perfil, @nivel_acesso, @status, @login, @senha_hash, @observacoes
    )
  `);

  const tx = db.transaction(() => {
    seedColabs.forEach(c => insertColab.run(c));
  });

  tx();
}

function seedDatabase() {
  if (!db) return;

  const seedProdutos = [
    { sku: 'FER-ALC-001', nome: 'Alicate Universal 8 Polegadas Isolado 1000V', categoria: 'Ferramentas', marca: 'Tramontina Pro', unidade: 'UN', qtd: 12, min: 5, preco: 45.20, local: 'Bancada B-05', tamanho: '8"', cor: 'Amarelo/Vermelho', peso: '380g', patrimonio: 'PAT-0010', tag: 'FER-01', ca: null, numero_serie: 'SN-7841' },
    { sku: 'ELE-CAB-030', nome: 'Cabo de Rede UTP Cat6 100% Cobre (Bobina 305m)', categoria: 'Elétrica e TI', marca: 'Furukawa', unidade: 'CX', qtd: 2, min: 4, preco: 490.00, local: 'Depósito D-02', tamanho: '305m', cor: 'Azul', peso: '12.5kg', patrimonio: null, tag: 'TI-09', ca: null, numero_serie: 'BOB-2026-X' },
    { sku: 'EPI-CAP-001', nome: 'Capacete de Segurança com Jugular Azul', categoria: 'EPI / Segurança', marca: 'MSA', unidade: 'UN', qtd: 18, min: 10, preco: 32.50, local: 'Prateleira A-01', tamanho: 'Único', cor: 'Azul', peso: '310g', patrimonio: null, tag: null, ca: '31469', numero_serie: null },
    { sku: 'ELE-DIS-031', nome: 'Disjuntor Bipolar Din 32A Curva C', categoria: 'Elétrica e TI', marca: 'Schneider Electric', unidade: 'UN', qtd: 30, min: 10, preco: 28.75, local: 'Gaveteiro E-08', tamanho: 'Padrão DIN', cor: 'Branco', peso: '180g', patrimonio: null, tag: null, ca: null, numero_serie: null },
    { sku: 'FER-CHV-010', nome: 'Jogo de Chaves de Fenda e Phillips 6 Peças', categoria: 'Ferramentas', marca: 'Gedore', unidade: 'JG', qtd: 8, min: 3, preco: 68.00, local: 'Bancada B-04', tamanho: '6 Peças', cor: 'Vermelho', peso: '520g', patrimonio: 'PAT-0015', tag: 'FER-05', ca: null, numero_serie: null },
    { sku: 'EPI-LUV-002', nome: 'Luva de Vaqueta Mista Tamanho G', categoria: 'EPI / Segurança', marca: 'Danny', unidade: 'PAR', qtd: 4, min: 15, preco: 18.90, local: 'Prateleira A-03', tamanho: 'G', cor: 'Cinza', peso: '120g', patrimonio: null, tag: null, ca: '28450', numero_serie: null },
    { sku: 'SUP-FIT-005', nome: 'Fita Isolante 3M Imperial 19mm x 20m', categoria: 'Elétrica e TI', marca: '3M', unidade: 'UN', qtd: 45, min: 10, preco: 9.80, local: 'Gaveteiro E-01', tamanho: '19mm x 20m', cor: 'Preto', peso: '80g', patrimonio: null, tag: null, ca: null, numero_serie: null },
    { sku: 'FER-TRN-003', nome: 'Trena Métrica Profissional 8 Metros Emborrachada', categoria: 'Ferramentas', marca: 'Lufkin', unidade: 'UN', qtd: 0, min: 5, preco: 35.00, local: 'Bancada B-01', tamanho: '8m', cor: 'Laranja/Preto', peso: '320g', patrimonio: null, tag: null, ca: null, numero_serie: null }
  ];

  const insertProd = db.prepare(`
    INSERT INTO produtos (
      sku, nome, categoria, marca, unidade_medida, quantidade, estoque_minimo, 
      preco_unitario, localizacao, tamanho, cor, peso, numero_serie, ca, patrimonio, tag
    ) VALUES (
      @sku, @nome, @categoria, @marca, @unidade, @qtd, @min, 
      @preco, @local, @tamanho, @cor, @peso, @numero_serie, @ca, @patrimonio, @tag
    )
  `);

  const insertMov = db.prepare(`
    INSERT INTO movimentacoes (produto_id, tipo, quantidade, motivo, responsavel, documento_ref)
    VALUES (@produto_id, @tipo, @quantidade, @motivo, @responsavel, @documento_ref)
  `);

  const tx = db.transaction(() => {
    seedProdutos.forEach(p => {
      const res = insertProd.run(p);
      if (p.qtd > 0) {
        insertMov.run({
          produto_id: res.lastInsertRowid,
          tipo: 'ENTRADA',
          quantidade: p.qtd,
          motivo: 'Carga inicial do inventário',
          responsavel: 'Jozivam Silva',
          documento_ref: 'IMPLANTACAO-01'
        });
      }
    });
  });

  tx();
}

// Inicializa SQLite apenas quando rodando localmente (fora da Vercel e sem driver Supabase)
if (!isVercel && !isSupabaseDriver) {
  try {
    const Database = require('better-sqlite3');
    const dbPath = path.resolve(__dirname, 'almoxarifado.sqlite');
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initDatabase();
  } catch (err) {
    console.error('Aviso ao inicializar SQLite local:', err.message);
  }
} else {
  console.log('Ambiente em nuvem/Vercel ou DB_DRIVER=supabase ativo. SQLite local desativado com segurança.');
}

module.exports = db;
