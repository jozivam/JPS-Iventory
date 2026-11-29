const db = require('../../config/database');
const { supabase } = require('../../config/supabase');
const bcrypt = require('bcryptjs');
const Obra = require('./Obra');

const isVercel = !!process.env.VERCEL;
const isSupabaseDriver = process.env.DB_DRIVER === 'supabase';
const useSupabase = isVercel || isSupabaseDriver;

const NIVEIS_SISTEMA_VALIDOS = ['ADMIN', 'ALMOXARIFE', 'OPERADOR_FICHAS', 'VISUALIZADOR'];

class Colaborador {
  /**
   * Lista todos os colaboradores com filtros opcionais
   */
  static async findAll({ busca, tipo_perfil, nivel_acesso, status } = {}) {
    if (useSupabase && supabase) {
      let q = supabase.from('colaboradores').select('*');

      if (busca && busca.trim()) {
        const b = busca.trim();
        q = q.or(`nome.ilike.%${b}%,matricula.ilike.%${b}%,cargo.ilike.%${b}%,departamento.ilike.%${b}%,email.ilike.%${b}%,telefone.ilike.%${b}%`);
      }

      if (tipo_perfil && tipo_perfil.trim()) {
        q = q.eq('tipo_perfil', tipo_perfil.trim());
      }

      if (nivel_acesso && nivel_acesso.trim()) {
        q = q.eq('nivel_acesso', nivel_acesso.trim());
      }

      if (status && status.trim()) {
        q = q.eq('status', status.trim());
      }

      const { data, error } = await q.order('nome', { ascending: true });
      if (error) {
        console.error('Erro ao buscar colaboradores no Supabase:', error);
        return [];
      }
      return data || [];
    }

    if (!db) return [];

    let sql = `SELECT * FROM colaboradores WHERE 1=1`;
    const params = {};

    if (busca && busca.trim()) {
      sql += ` AND (
        nome LIKE @busca 
        OR matricula LIKE @busca 
        OR cargo LIKE @busca 
        OR departamento LIKE @busca 
        OR email LIKE @busca 
        OR telefone LIKE @busca
      )`;
      params.busca = `%${busca.trim()}%`;
    }

    if (tipo_perfil && tipo_perfil.trim()) {
      sql += ` AND tipo_perfil = @tipo_perfil`;
      params.tipo_perfil = tipo_perfil.trim();
    }

    if (nivel_acesso && nivel_acesso.trim()) {
      sql += ` AND nivel_acesso = @nivel_acesso`;
      params.nivel_acesso = nivel_acesso.trim();
    }

    if (status && status.trim()) {
      sql += ` AND status = @status`;
      params.status = status.trim();
    }

    sql += ` ORDER BY nome ASC`;

    return db.prepare(sql).all(params);
  }

  /**
   * Busca um colaborador por ID
   */
  static async findById(id) {
    if (useSupabase && supabase) {
      const { data, error } = await supabase.from('colaboradores').select('*').eq('id', id).single();
      if (error) return null;
      return data;
    }

    if (!db) return null;
    return db.prepare('SELECT * FROM colaboradores WHERE id = ?').get(id);
  }

  /**
   * Busca um colaborador por login, e-mail ou matrícula (case-insensitive)
   */
  static async findByCredencial(identificador) {
    if (!identificador || !String(identificador).trim()) return null;
    const termo = String(identificador).trim().replace(/^@/, '');
    const termoLower = termo.toLowerCase();
    const termoUpper = termo.toUpperCase();

    if (useSupabase && supabase) {
      // Tenta busca exata por login (lowercase)
      let { data } = await supabase
        .from('colaboradores')
        .select('*')
        .ilike('login', termoLower)
        .limit(1);

      if (data && data.length > 0) return data[0];

      // Tenta busca por e-mail
      ({ data } = await supabase
        .from('colaboradores')
        .select('*')
        .ilike('email', termoLower)
        .limit(1));

      if (data && data.length > 0) return data[0];

      // Tenta busca por matrícula
      ({ data } = await supabase
        .from('colaboradores')
        .select('*')
        .ilike('matricula', termoUpper)
        .limit(1));

      return data && data.length > 0 ? data[0] : null;
    }

    if (!db) return null;
    return db.prepare(`
      SELECT * FROM colaboradores
      WHERE LOWER(login) = LOWER(?)
         OR LOWER(email) = LOWER(?)
         OR LOWER(matricula) = LOWER(?)
      LIMIT 1
    `).get(termo, termo, termo);
  }

  /**
   * Autentica um usuário autorizado do sistema (perfil SISTEMA + status ATIVO + senha válida)
   */
  static async autenticar(identificador, senha) {
    const colab = await this.findByCredencial(identificador);

    if (!colab) {
      return { ok: false, erro: 'Usuário ou senha inválidos.' };
    }

    if (colab.tipo_perfil !== 'SISTEMA') {
      return {
        ok: false,
        erro: 'Acesso não autorizado. Este cadastro é de Técnico de Campo e não possui permissão para entrar no sistema.'
      };
    }

    if (colab.status !== 'ATIVO') {
      return {
        ok: false,
        erro: 'Seu acesso está inativo ou bloqueado. Contate o Administrador do Almoxarifado.'
      };
    }

    if (!colab.senha_hash || !bcrypt.compareSync(String(senha || ''), colab.senha_hash)) {
      return { ok: false, erro: 'Usuário ou senha inválidos.' };
    }

    const { senha_hash, ...usuarioSeguro } = colab;
    return { ok: true, usuario: usuarioSeguro };
  }

  /**
   * Permite que o usuário logado altere sua própria senha
   */
  static async alterarPropriaSenha(id, senhaAtual, novaSenha) {
    const colab = await this.findById(id);
    if (!colab) {
      throw new Error('Usuário não encontrado.');
    }

    if (!colab.senha_hash || !bcrypt.compareSync(String(senhaAtual || ''), colab.senha_hash)) {
      throw new Error('A senha atual informada está incorreta.');
    }

    const novaSenhaLimpa = String(novaSenha || '').trim();
    if (novaSenhaLimpa.length < 4) {
      throw new Error('A nova senha deve conter pelo menos 4 caracteres.');
    }

    const novoHash = bcrypt.hashSync(novaSenhaLimpa, 10);

    if (useSupabase && supabase) {
      const { error } = await supabase
        .from('colaboradores')
        .update({ senha_hash: novoHash })
        .eq('id', id);
      if (error) throw new Error('Erro ao atualizar senha no Supabase: ' + error.message);
      return true;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    db.prepare(`
      UPDATE colaboradores
      SET senha_hash = ?, atualizado_em = datetime('now', 'localtime')
      WHERE id = ?
    `).run(novoHash, id);

    return true;
  }

  /**
   * Conta quantos administradores ativos existem no sistema (evita bloqueio acidental)
   */
  static async countAdminsAtivos() {
    const todos = await this.findAll({
      tipo_perfil: 'SISTEMA',
      nivel_acesso: 'ADMIN',
      status: 'ATIVO'
    });
    return todos.length;
  }

  /**
   * Estatísticas da equipe (Total, Usuários do Sistema, Técnicos Solicitantes, Ativos)
   */
  static async getEstatisticas() {
    const todos = await this.findAll();

    const total = todos.length;
    const sistema = todos.filter(c => c.tipo_perfil === 'SISTEMA').length;
    const tecnicos = todos.filter(c => c.tipo_perfil === 'TECNICO').length;
    const ativos = todos.filter(c => c.status === 'ATIVO').length;
    const inativos = todos.filter(c => c.status === 'INATIVO').length;

    return { total, sistema, tecnicos, ativos, inativos };
  }

  /**
   * Busca empréstimos em aberto vinculados ao colaborador
   */
  static async findEmprestimosAtivos(colaboradorNome) {
    if (!colaboradorNome || !colaboradorNome.trim()) return [];
    const nome = colaboradorNome.trim();

    if (useSupabase && supabase) {
      const { data, error } = await supabase
        .from('movimentacoes')
        .select('*, produtos(nome, sku, unidade_medida)')
        .eq('status_emprestimo', 'PENDENTE')
        .ilike('colaborador', `%${nome}%`)
        .order('id', { ascending: false });

      if (error) {
        console.warn('Erro ao buscar empréstimos do colaborador no Supabase:', error);
        return [];
      }

      return (data || []).map(m => ({
        ...m,
        produto_nome: m.produtos ? m.produtos.nome : 'Item',
        produto_sku: m.produtos ? m.produtos.sku : '',
        produto_unidade: m.produtos ? m.produtos.unidade_medida : 'UN'
      }));
    }

    if (!db) return [];

    const sql = `
      SELECT 
        m.*,
        p.nome as produto_nome,
        p.sku as produto_sku,
        p.unidade_medida as produto_unidade
      FROM movimentacoes m
      JOIN produtos p ON m.produto_id = p.id
      WHERE m.status_emprestimo = 'PENDENTE'
        AND m.colaborador LIKE ?
      ORDER BY m.id DESC
    `;
    return db.prepare(sql).all(`%${nome}%`);
  }

  /**
   * Obtém a Ficha Completa e GLOBAL do Colaborador (todas as obras e almoxarifados)
   * Permite ver o que o colaborador retirou, devolveu ou ainda tem em posse em OUTRAS obras.
   */
  static async getFicha(id) {
    const [colaborador, { obraById, almoxById }, padrao] = await Promise.all([
      this.findById(id),
      Obra.getMapas(),
      Obra.getPadrao()
    ]);

    if (!colaborador) {
      throw new Error('Colaborador não encontrado.');
    }

    const obraAtualColab = colaborador.obra_id ? obraById.get(String(colaborador.obra_id)) : null;
    colaborador.obra_nome = obraAtualColab ? obraAtualColab.nome : null;

    let movimentacoes = [];

    if (useSupabase && supabase) {
      // Busca TODAS as movimentações do colaborador em TODAS as obras (ficha global)
      const { data, error } = await supabase
        .from('movimentacoes')
        .select('*, produtos(nome, sku, unidade_medida, categoria, marca, obra_id, almoxarifado_id)')
        .or(`colaborador_id.eq.${colaborador.id},colaborador.ilike.%${colaborador.nome}%`)
        .order('id', { ascending: false });

      if (error) {
        console.error('Erro ao buscar movimentações da ficha no Supabase:', error);
      } else if (data) {
        movimentacoes = data.map(m => {
          const oid = m.obra_id ? Number(m.obra_id) : (m.produtos && m.produtos.obra_id ? Number(m.produtos.obra_id) : padrao.obra_id);
          const aid = m.almoxarifado_id ? Number(m.almoxarifado_id) : (m.produtos && m.produtos.almoxarifado_id ? Number(m.produtos.almoxarifado_id) : padrao.almoxarifado_id);
          const obraObj = obraById.get(String(oid)) || padrao.obra;
          const almoxObj = almoxById.get(String(aid)) || padrao.almoxarifado;
          return {
            ...m,
            obra_id: oid,
            almoxarifado_id: aid,
            obra_nome: obraObj ? obraObj.nome : 'Obra Principal',
            obra_codigo: obraObj ? obraObj.codigo : 'OBR-001',
            almoxarifado_nome: almoxObj ? almoxObj.nome : 'Almoxarifado Central',
            produto_nome: m.produtos ? m.produtos.nome : 'Item',
            produto_sku: m.produtos ? m.produtos.sku : '',
            produto_unidade: m.produtos ? m.produtos.unidade_medida : 'UN',
            produto_categoria: require('./Produto').normalizarCategoria(m.produtos ? m.produtos.categoria : 'Geral'),
            produto_marca: m.produtos ? m.produtos.marca : ''
          };
        });
      }
    } else if (db) {
      const sql = `
        SELECT 
          m.*,
          COALESCE(m.obra_id, p.obra_id, ?) as obra_id,
          COALESCE(m.almoxarifado_id, p.almoxarifado_id, ?) as almoxarifado_id,
          p.nome as produto_nome,
          p.sku as produto_sku,
          p.unidade_medida as produto_unidade,
          p.categoria as produto_categoria,
          p.marca as produto_marca
        FROM movimentacoes m
        JOIN produtos p ON m.produto_id = p.id
        WHERE m.colaborador_id = ? OR m.colaborador LIKE ?
        ORDER BY m.id DESC
      `;
      movimentacoes = db.prepare(sql).all(padrao.obra_id, padrao.almoxarifado_id, colaborador.id, `%${colaborador.nome}%`).map(m => {
        const oid = m.obra_id ? Number(m.obra_id) : padrao.obra_id;
        const aid = m.almoxarifado_id ? Number(m.almoxarifado_id) : padrao.almoxarifado_id;
        const obraObj = obraById.get(String(oid)) || padrao.obra;
        const almoxObj = almoxById.get(String(aid)) || padrao.almoxarifado;
        return {
          ...m,
          obra_id: oid,
          almoxarifado_id: aid,
          obra_nome: obraObj ? obraObj.nome : 'Obra Principal',
          obra_codigo: obraObj ? obraObj.codigo : 'OBR-001',
          almoxarifado_nome: almoxObj ? almoxObj.nome : 'Almoxarifado Central'
        };
      });
    }

    // Métricas consolidadas da Ficha Global
    const totalSaidasQtd = movimentacoes
      .filter(m => m.tipo === 'SAIDA' || m.tipo === 'TROCA')
      .reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

    const totalEmprestimosQtd = movimentacoes
      .filter(m => m.tipo === 'EMPRESTIMO')
      .reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

    const emprestimosAtivos = movimentacoes.filter(m => m.tipo === 'EMPRESTIMO' && m.status_emprestimo === 'PENDENTE');
    const totalEmprestimosAtivosQtd = emprestimosAtivos.reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

    const totalDevolucoesQtd = movimentacoes
      .filter(m => m.tipo === 'DEVOLUCAO' || (m.tipo === 'EMPRESTIMO' && m.status_emprestimo === 'DEVOLVIDO'))
      .reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

    // Resumo consolidado por Obra por onde o colaborador passou
    const resumoObraMap = new Map();
    for (const m of movimentacoes) {
      const oid = String(m.obra_id || padrao.obra_id);
      if (!resumoObraMap.has(oid)) {
        resumoObraMap.set(oid, {
          obra_id: Number(oid),
          obra_nome: m.obra_nome || 'Obra Principal',
          obra_codigo: m.obra_codigo || 'OBR-001',
          cautelasAbertasQtd: 0,
          cautelasAbertasCount: 0,
          saidasQtd: 0,
          devolucoesQtd: 0,
          totalLancamentos: 0
        });
      }
      const r = resumoObraMap.get(oid);
      const q = Number(m.quantidade || 0);
      r.totalLancamentos++;
      if (m.tipo === 'EMPRESTIMO' && m.status_emprestimo === 'PENDENTE') {
        r.cautelasAbertasQtd += q;
        r.cautelasAbertasCount++;
      } else if (m.tipo === 'SAIDA' || m.tipo === 'TROCA') {
        r.saidasQtd += q;
      } else if (m.tipo === 'DEVOLUCAO' || (m.tipo === 'EMPRESTIMO' && m.status_emprestimo === 'DEVOLVIDO')) {
        r.devolucoesQtd += q;
      }
    }
    const resumoPorObra = Array.from(resumoObraMap.values()).sort((a, b) => b.cautelasAbertasQtd - a.cautelasAbertasQtd || b.totalLancamentos - a.totalLancamentos);

    const estatisticasFicha = {
      totalLancamentos: movimentacoes.length,
      totalSaidasQtd,
      totalEmprestimosQtd,
      totalEmprestimosAtivosQtd,
      totalDevolucoesQtd,
      totalEmprestimosPendentesCount: emprestimosAtivos.length,
      totalObrasComRegistro: resumoPorObra.length
    };

    return {
      colaborador,
      estatisticasFicha,
      emprestimosAtivos,
      movimentacoes,
      resumoPorObra
    };
  }

  /**
   * Lista todos os colaboradores acompanhados do resumo de sua ficha (ferramentas em posse, etc)
   */
  static async listarComResumoFicha() {
    const colaboradores = await this.findAll();

    let pendencias = [];

    if (useSupabase && supabase) {
      const { data: p } = await supabase
        .from('movimentacoes')
        .select('colaborador_id, colaborador, tipo, status_emprestimo, quantidade');
      pendencias = p || [];
    } else if (db) {
      pendencias = db.prepare('SELECT colaborador_id, colaborador, tipo, status_emprestimo, quantidade FROM movimentacoes').all();
    }

    return colaboradores.map(c => {
      // Movimentações vinculadas a este colaborador
      const movsDoColab = pendencias.filter(m => 
        (m.colaborador_id && String(m.colaborador_id) === String(c.id)) ||
        (m.colaborador && m.colaborador.toLowerCase() === c.nome.toLowerCase())
      );

      const ferramentasEmAberto = movsDoColab
        .filter(m => m.tipo === 'EMPRESTIMO' && m.status_emprestimo === 'PENDENTE')
        .reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

      const totalSaidas = movsDoColab
        .filter(m => m.tipo === 'SAIDA' || m.tipo === 'TROCA')
        .reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

      const totalDevolucoes = movsDoColab
        .filter(m => m.tipo === 'DEVOLUCAO' || (m.tipo === 'EMPRESTIMO' && m.status_emprestimo === 'DEVOLVIDO'))
        .reduce((acc, m) => acc + Number(m.quantidade || 0), 0);

      return {
        ...c,
        ferramentasEmAberto,
        totalSaidas,
        totalDevolucoes,
        totalLancamentos: movsDoColab.length,
        temPendencia: ferramentasEmAberto > 0
      };
    });
  }

  /**
   * Cadastra novo colaborador ou usuário do sistema
   */
  static async create({
    nome,
    matricula,
    cargo,
    departamento,
    email,
    telefone,
    tipo_perfil = 'TECNICO',
    nivel_acesso = 'SOLICITANTE',
    status = 'ATIVO',
    login,
    senha,
    observacoes
  }) {
    if (!nome || !nome.trim()) {
      throw new Error('O nome do colaborador é obrigatório.');
    }

    // Regra de negócio: Técnico é estritamente Solicitante de Balcão
    const perfilFinal = tipo_perfil === 'SISTEMA' ? 'SISTEMA' : 'TECNICO';
    let nivelFinal = 'SOLICITANTE';
    if (perfilFinal === 'SISTEMA') {
      nivelFinal = NIVEIS_SISTEMA_VALIDOS.includes(nivel_acesso) ? nivel_acesso : 'ALMOXARIFE';
    }

    // Gera matrícula automática caso não informada
    let matriculaFinal = matricula ? matricula.trim().toUpperCase() : null;
    if (!matriculaFinal) {
      const prefixo = perfilFinal === 'SISTEMA' ? 'ALM' : 'TEC';
      const randomNum = Math.floor(100 + Math.random() * 900);
      matriculaFinal = `${prefixo}-${randomNum}`;
    }

    // Configuração de Login e Senha para Usuários do Sistema
    let loginFinal = null;
    let senhaHashFinal = null;

    if (perfilFinal === 'SISTEMA') {
      if (login && login.trim()) {
        loginFinal = login.trim().toLowerCase();
      } else if (email && email.includes('@')) {
        loginFinal = email.split('@')[0].trim().toLowerCase();
      } else {
        loginFinal = matriculaFinal.toLowerCase();
      }

      const senhaPlana = (senha && senha.trim()) ? senha.trim() : '123456';
      senhaHashFinal = bcrypt.hashSync(senhaPlana, 10);
    }

    const payload = {
      nome: nome.trim(),
      matricula: matriculaFinal,
      cargo: cargo ? cargo.trim() : null,
      departamento: departamento ? departamento.trim() : null,
      email: email ? email.trim() : null,
      telefone: telefone ? telefone.trim() : null,
      tipo_perfil: perfilFinal,
      nivel_acesso: nivelFinal,
      status: status === 'INATIVO' ? 'INATIVO' : 'ATIVO',
      login: loginFinal,
      senha_hash: senhaHashFinal,
      observacoes: observacoes ? observacoes.trim() : null,
      obra_id: arguments[0].obra_id ? parseInt(arguments[0].obra_id, 10) : null,
      almoxarifado_id: arguments[0].almoxarifado_id ? parseInt(arguments[0].almoxarifado_id, 10) : null
    };

    if (useSupabase && supabase) {
      let { data, error } = await supabase.from('colaboradores').insert(payload).select().single();
      if (error && (String(error.message || '').includes('column') || error.code === 'PGRST204')) {
        const { obra_id: _o, almoxarifado_id: _a, ...legacy } = payload;
        ({ data, error } = await supabase.from('colaboradores').insert(legacy).select().single());
      }
      if (error) {
        if (error.code === '23505') {
          if (error.message.includes('login') || error.details?.includes('login')) {
            throw new Error(`O login "${loginFinal}" já está cadastrado para outro usuário.`);
          }
          throw new Error(`A matrícula "${matriculaFinal}" já está cadastrada para outro colaborador.`);
        }
        throw new Error('Erro ao salvar no Supabase: ' + error.message);
      }
      return data;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    try {
      const stmt = db.prepare(`
        INSERT INTO colaboradores (
          nome, matricula, cargo, departamento, email, telefone,
          tipo_perfil, nivel_acesso, status, login, senha_hash, observacoes,
          obra_id, almoxarifado_id
        ) VALUES (
          @nome, @matricula, @cargo, @departamento, @email, @telefone,
          @tipo_perfil, @nivel_acesso, @status, @login, @senha_hash, @observacoes,
          @obra_id, @almoxarifado_id
        )
      `);
      const res = stmt.run(payload);
      return { id: res.lastInsertRowid, ...payload };
    } catch (err) {
      if (err.message.includes('UNIQUE constraint failed: colaboradores.login')) {
        throw new Error(`O login "${loginFinal}" já está cadastrado para outro usuário.`);
      }
      if (err.message.includes('UNIQUE constraint failed: colaboradores.matricula')) {
        throw new Error(`A matrícula "${matriculaFinal}" já está cadastrada.`);
      }
      throw err;
    }
  }

  /**
   * Atualiza dados cadastrais
   */
  static async update(id, {
    nome,
    matricula,
    cargo,
    departamento,
    email,
    telefone,
    tipo_perfil,
    nivel_acesso,
    status,
    login,
    senha,
    observacoes
  }) {
    if (!nome || !nome.trim()) {
      throw new Error('O nome do colaborador é obrigatório.');
    }

    const colabAtual = await this.findById(id);
    if (!colabAtual) {
      throw new Error('Colaborador não encontrado.');
    }

    const perfilFinal = tipo_perfil === 'SISTEMA' ? 'SISTEMA' : 'TECNICO';
    let nivelFinal = 'SOLICITANTE';
    if (perfilFinal === 'SISTEMA') {
      nivelFinal = NIVEIS_SISTEMA_VALIDOS.includes(nivel_acesso) ? nivel_acesso : 'ALMOXARIFE';
    }

    let loginFinal = null;
    let senhaHashFinal = null;

    if (perfilFinal === 'SISTEMA') {
      if (login && login.trim()) {
        loginFinal = login.trim().toLowerCase();
      } else {
        loginFinal = colabAtual.login || (email && email.includes('@') ? email.split('@')[0].trim().toLowerCase() : (matricula || colabAtual.matricula || '').toLowerCase());
      }

      if (senha && senha.trim()) {
        senhaHashFinal = bcrypt.hashSync(senha.trim(), 10);
      } else {
        senhaHashFinal = colabAtual.senha_hash || bcrypt.hashSync('123456', 10);
      }
    }

    const payload = {
      nome: nome.trim(),
      matricula: matricula ? matricula.trim().toUpperCase() : null,
      cargo: cargo ? cargo.trim() : null,
      departamento: departamento ? departamento.trim() : null,
      email: email ? email.trim() : null,
      telefone: telefone ? telefone.trim() : null,
      tipo_perfil: perfilFinal,
      nivel_acesso: nivelFinal,
      status: status === 'INATIVO' ? 'INATIVO' : 'ATIVO',
      login: loginFinal,
      senha_hash: senhaHashFinal,
      observacoes: observacoes ? observacoes.trim() : null,
      obra_id: arguments[1].obra_id !== undefined ? (arguments[1].obra_id ? parseInt(arguments[1].obra_id, 10) : null) : (colabAtual.obra_id || null),
      almoxarifado_id: arguments[1].almoxarifado_id !== undefined ? (arguments[1].almoxarifado_id ? parseInt(arguments[1].almoxarifado_id, 10) : null) : (colabAtual.almoxarifado_id || null)
    };

    if (useSupabase && supabase) {
      let { data, error } = await supabase.from('colaboradores').update(payload).eq('id', id).select().single();
      if (error && (String(error.message || '').includes('column') || error.code === 'PGRST204')) {
        const { obra_id: _o, almoxarifado_id: _a, ...legacy } = payload;
        ({ data, error } = await supabase.from('colaboradores').update(legacy).eq('id', id).select().single());
      }
      if (error) {
        if (error.code === '23505') {
          if (error.message.includes('login') || error.details?.includes('login')) {
            throw new Error(`O login "${loginFinal}" já está cadastrado para outro usuário.`);
          }
        }
        throw new Error('Erro ao atualizar no Supabase: ' + error.message);
      }
      return data;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    try {
      db.prepare(`
        UPDATE colaboradores SET
          nome = @nome,
          matricula = @matricula,
          cargo = @cargo,
          departamento = @departamento,
          email = @email,
          telefone = @telefone,
          tipo_perfil = @tipo_perfil,
          nivel_acesso = @nivel_acesso,
          status = @status,
          login = @login,
          senha_hash = @senha_hash,
          observacoes = @observacoes,
          obra_id = @obra_id,
          almoxarifado_id = @almoxarifado_id,
          atualizado_em = datetime('now', 'localtime')
        WHERE id = @id
      `).run({ id, ...payload });
    } catch (err) {
      if (err.message.includes('UNIQUE constraint failed: colaboradores.login')) {
        throw new Error(`O login "${loginFinal}" já está cadastrado para outro usuário.`);
      }
      throw err;
    }

    return this.findById(id);
  }

  /**
   * Atualiza especificamente o Nível de Acesso e Perfil do Usuário
   */
  static async updateNivelAcesso(id, { tipo_perfil, nivel_acesso, login, senha }) {
    const colabAtual = await this.findById(id);
    if (!colabAtual) {
      throw new Error('Colaborador não encontrado.');
    }

    const perfilFinal = tipo_perfil === 'SISTEMA' ? 'SISTEMA' : 'TECNICO';
    let nivelFinal = 'SOLICITANTE';
    if (perfilFinal === 'SISTEMA') {
      nivelFinal = NIVEIS_SISTEMA_VALIDOS.includes(nivel_acesso) ? nivel_acesso : 'ALMOXARIFE';
    }

    let loginFinal = colabAtual.login;
    let senhaHashFinal = colabAtual.senha_hash;

    if (perfilFinal === 'SISTEMA') {
      if (login && login.trim()) {
        loginFinal = login.trim().toLowerCase();
      } else if (!loginFinal) {
        loginFinal = colabAtual.email ? colabAtual.email.split('@')[0].trim().toLowerCase() : colabAtual.matricula.toLowerCase();
      }

      if (senha && senha.trim()) {
        senhaHashFinal = bcrypt.hashSync(senha.trim(), 10);
      } else if (!senhaHashFinal) {
        senhaHashFinal = bcrypt.hashSync('123456', 10);
      }
    } else {
      loginFinal = null;
      senhaHashFinal = null;
    }

    const payload = {
      tipo_perfil: perfilFinal,
      nivel_acesso: nivelFinal,
      login: loginFinal,
      senha_hash: senhaHashFinal
    };

    if (useSupabase && supabase) {
      const { data, error } = await supabase.from('colaboradores').update(payload).eq('id', id).select().single();
      if (error) throw new Error('Erro ao alterar nível de acesso no Supabase: ' + error.message);
      return data;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    db.prepare(`
      UPDATE colaboradores SET
        tipo_perfil = @tipo_perfil,
        nivel_acesso = @nivel_acesso,
        login = @login,
        senha_hash = @senha_hash,
        atualizado_em = datetime('now', 'localtime')
      WHERE id = @id
    `).run({ id, ...payload });

    return this.findById(id);
  }

  /**
   * Exclui um colaborador
   */
  static async delete(id) {
    const colab = await this.findById(id);
    if (!colab) {
      throw new Error('Colaborador não encontrado.');
    }

    // Verifica se possui empréstimos pendentes
    const pendentes = await this.findEmprestimosAtivos(colab.nome);
    if (pendentes.length > 0) {
      throw new Error(`Não é possível excluir "${colab.nome}". Existem ${pendentes.length} ferramenta(s) emprestada(s) em aberto vinculadas a este colaborador.`);
    }

    if (useSupabase && supabase) {
      const { error } = await supabase.from('colaboradores').delete().eq('id', id);
      if (error) throw new Error('Erro ao excluir no Supabase: ' + error.message);
      return colab;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    db.prepare('DELETE FROM colaboradores WHERE id = ?').run(id);
    return colab;
  }

  /**
   * Salva ou remove a assinatura digital na Ficha Individual do Colaborador
   * papel: 'COLABORADOR' | 'RESPONSAVEL'
   */
  static async salvarAssinatura(id, { papel, assinatura_base64, cpf_rg, responsavel_nome } = {}) {
    const colab = await this.findById(id);
    if (!colab) {
      throw new Error('Colaborador não encontrado.');
    }

    const papelNorm = String(papel || '').toUpperCase();
    if (papelNorm !== 'COLABORADOR' && papelNorm !== 'RESPONSAVEL') {
      throw new Error('Tipo de assinatura inválido. Use COLABORADOR ou RESPONSAVEL.');
    }

    const img = assinatura_base64 ? String(assinatura_base64).trim() : null;
    if (img) {
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(img)) {
        throw new Error('Formato de imagem de assinatura inválido.');
      }
      if (img.length > 2 * 1024 * 1024) {
        throw new Error('A imagem da assinatura excede o limite permitido.');
      }
    }

    const agoraIso = img ? new Date().toISOString() : null;
    const payload = {};

    if (papelNorm === 'COLABORADOR') {
      payload.assinatura_colaborador = img;
      payload.assinatura_colaborador_em = agoraIso;
      if (cpf_rg !== undefined) {
        payload.cpf_rg = String(cpf_rg || '').trim() || null;
      }
    } else {
      payload.assinatura_responsavel = img;
      payload.assinatura_responsavel_em = agoraIso;
      payload.assinatura_responsavel_nome = img
        ? (String(responsavel_nome || '').trim() || 'Gestão de Almoxarifado')
        : null;
    }

    if (useSupabase && supabase) {
      const { error } = await supabase
        .from('colaboradores')
        .update(payload)
        .eq('id', id);

      if (error) {
        const msg = String(error.message || '');
        if (msg.includes('column') || msg.includes('schema cache') || error.code === '42703' || error.code === 'PGRST204') {
          return {
            salvoNoBanco: false,
            aviso: 'Assinatura aplicada localmente. Execute o script adicionar_assinatura_fichas.sql no Supabase para salvar permanentemente na nuvem.',
            dados: payload
          };
        }
        throw new Error('Erro ao salvar assinatura no Supabase: ' + error.message);
      }

      return { salvoNoBanco: true, dados: payload };
    }

    if (!db) throw new Error('Banco de dados não disponível');

    if (papelNorm === 'COLABORADOR') {
      db.prepare(`
        UPDATE colaboradores SET
          assinatura_colaborador = @assinatura_colaborador,
          assinatura_colaborador_em = @assinatura_colaborador_em,
          cpf_rg = CASE WHEN @atualizar_cpf = 1 THEN @cpf_rg ELSE cpf_rg END,
          atualizado_em = datetime('now', 'localtime')
        WHERE id = @id
      `).run({
        id,
        assinatura_colaborador: payload.assinatura_colaborador,
        assinatura_colaborador_em: payload.assinatura_colaborador_em,
        atualizar_cpf: cpf_rg !== undefined ? 1 : 0,
        cpf_rg: payload.cpf_rg !== undefined ? payload.cpf_rg : null
      });
    } else {
      db.prepare(`
        UPDATE colaboradores SET
          assinatura_responsavel = @assinatura_responsavel,
          assinatura_responsavel_nome = @assinatura_responsavel_nome,
          assinatura_responsavel_em = @assinatura_responsavel_em,
          atualizado_em = datetime('now', 'localtime')
        WHERE id = @id
      `).run({
        id,
        assinatura_responsavel: payload.assinatura_responsavel,
        assinatura_responsavel_nome: payload.assinatura_responsavel_nome,
        assinatura_responsavel_em: payload.assinatura_responsavel_em
      });
    }

    return { salvoNoBanco: true, dados: payload };
  }
}

module.exports = Colaborador;
