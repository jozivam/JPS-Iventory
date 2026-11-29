const db = require('../../config/database');
const { supabase } = require('../../config/supabase');

const isVercel = !!process.env.VERCEL;
const isSupabaseDriver = process.env.DB_DRIVER === 'supabase';
const useSupabase = isVercel || isSupabaseDriver;

// Cache em memória de curta duração (60s) para evitar dezenas de round-trips repetidos ao Supabase por página
const CACHE_OBRAS_TTL_MS = 60 * 1000;
const cacheObras = {
  ativas: { data: null, expiresAt: 0 },
  todas: { data: null, expiresAt: 0 }
};

function invalidarCacheObras() {
  cacheObras.ativas = { data: null, expiresAt: 0 };
  cacheObras.todas = { data: null, expiresAt: 0 };
}

// Fallback seguro caso o banco Supabase ainda não tenha executado o script multi_obras_almoxarifados.sql
const OBRA_FALLBACK = {
  id: 1,
  codigo: 'OBR-001',
  nome: 'Obra Principal',
  cidade_uf: 'Canteiro Padrão',
  responsavel: 'Gestão de Almoxarifado',
  status: 'ATIVA',
  observacoes: '',
  almoxarifados: [
    {
      id: 1,
      obra_id: 1,
      codigo: 'ALM-001',
      nome: 'Almoxarifado Central',
      responsavel: 'Gestão de Almoxarifado',
      localizacao: 'Canteiro Principal',
      status: 'ATIVO'
    }
  ]
};

function isMissingTableError(err) {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist') ||
    msg.includes('schema cache')
  );
}

class Obra {
  static invalidarCache() {
    invalidarCacheObras();
  }

  /**
   * Lista todas as obras com seus almoxarifados vinculados (com cache TTL de 60s para alta velocidade)
   */
  static async listarComAlmoxarifados({ incluirInativas = false, forceRefresh = false } = {}) {
    const slot = incluirInativas ? cacheObras.todas : cacheObras.ativas;
    if (!forceRefresh && slot.data && Date.now() < slot.expiresAt) {
      return slot.data;
    }

    if (useSupabase && supabase) {
      let qObras = supabase.from('obras').select('*').order('id', { ascending: true });
      if (!incluirInativas) qObras = qObras.eq('status', 'ATIVA');

      let qAlmox = supabase.from('almoxarifados').select('*').order('id', { ascending: true });
      if (!incluirInativas) qAlmox = qAlmox.eq('status', 'ATIVO');

      // Executa obras e almoxarifados em PARALELO (reduz latência pela metade)
      const [{ data: obras, error: errObras }, { data: almoxs, error: errAlmox }] = await Promise.all([qObras, qAlmox]);

      if (errObras) {
        console.error('Erro ao listar obras no Supabase:', errObras);
        return [{
          ...OBRA_FALLBACK,
          _migracaoPendente: true,
          _erroDiagnostico: errObras.message || String(errObras.code || 'Erro ao consultar tabela obras')
        }];
      }

      if (errAlmox && !isMissingTableError(errAlmox)) {
        console.error('Erro ao listar almoxarifados no Supabase:', errAlmox);
      }

      const listaAlmox = almoxs || [];
      if (!obras || obras.length === 0) {
        return [{
          ...OBRA_FALLBACK,
          _migracaoPendente: true,
          _erroDiagnostico: 'A tabela public.obras retornou 0 registros (verifique se o script SQL foi executado e se o RLS está desativado).'
        }];
      }

      const resultado = obras.map(o => ({
        ...o,
        almoxarifados: listaAlmox.filter(a => String(a.obra_id) === String(o.id))
      }));

      slot.data = resultado;
      slot.expiresAt = Date.now() + CACHE_OBRAS_TTL_MS;
      return resultado;
    }

    if (!db) return [{ ...OBRA_FALLBACK }];

    const obras = incluirInativas
      ? db.prepare('SELECT * FROM obras ORDER BY id ASC').all()
      : db.prepare("SELECT * FROM obras WHERE status = 'ATIVA' ORDER BY id ASC").all();

    const almoxs = incluirInativas
      ? db.prepare('SELECT * FROM almoxarifados ORDER BY id ASC').all()
      : db.prepare("SELECT * FROM almoxarifados WHERE status = 'ATIVO' ORDER BY id ASC").all();

    if (!obras || obras.length === 0) return [{ ...OBRA_FALLBACK }];

    const resultado = obras.map(o => ({
      ...o,
      almoxarifados: almoxs.filter(a => String(a.obra_id) === String(o.id))
    }));
    slot.data = resultado;
    slot.expiresAt = Date.now() + CACHE_OBRAS_TTL_MS;
    return resultado;
  }

  /**
   * Retorna mapas rápidos { obraById, almoxById } para enriquecer produtos/movimentações/fichas
   */
  static async getMapas() {
    const obras = await this.listarComAlmoxarifados({ incluirInativas: true });
    const obraById = new Map();
    const almoxById = new Map();

    for (const o of obras) {
      obraById.set(String(o.id), o);
      for (const a of (o.almoxarifados || [])) {
        almoxById.set(String(a.id), { ...a, obra_nome: o.nome, obra_codigo: o.codigo });
      }
    }

    return { obras, obraById, almoxById };
  }

  /**
   * Retorna IDs padrão (primeira obra ativa e primeiro almoxarifado ativo)
   */
  static async getPadrao() {
    const obras = await this.listarComAlmoxarifados();
    const primeiraObra = obras[0] || OBRA_FALLBACK;
    const primeiroAlmox = (primeiraObra.almoxarifados && primeiraObra.almoxarifados[0]) || OBRA_FALLBACK.almoxarifados[0];
    return {
      obra_id: Number(primeiraObra.id),
      almoxarifado_id: Number(primeiroAlmox.id),
      obra: primeiraObra,
      almoxarifado: primeiroAlmox
    };
  }

  /**
   * Busca uma obra por ID com seus almoxarifados
   */
  static async findById(id) {
    if (!id) return null;
    const todas = await this.listarComAlmoxarifados({ incluirInativas: true });
    return todas.find(o => String(o.id) === String(id)) || null;
  }

  /**
   * Busca um almoxarifado por ID
   */
  static async findAlmoxarifadoById(id) {
    if (!id) return null;
    const { almoxById } = await this.getMapas();
    return almoxById.get(String(id)) || null;
  }

  /**
   * Cria uma nova Obra e automaticamente cria seu primeiro Almoxarifado (padrão ou customizado)
   */
  static async create({ codigo, nome, cidade_uf, responsavel, status = 'ATIVA', observacoes, almoxarifado_inicial_nome }) {
    if (!nome || !nome.trim()) {
      throw new Error('O nome da obra / canteiro é obrigatório.');
    }

    const codFinal = (codigo && codigo.trim())
      ? codigo.trim().toUpperCase()
      : `OBR-${Math.floor(100 + Math.random() * 900)}`;

    const payload = {
      codigo: codFinal,
      nome: nome.trim(),
      cidade_uf: cidade_uf ? cidade_uf.trim() : null,
      responsavel: responsavel ? responsavel.trim() : null,
      status: ['ATIVA', 'INATIVA', 'ENCERRADA'].includes(status) ? status : 'ATIVA',
      observacoes: observacoes ? observacoes.trim() : null
    };

    const nomeAlmoxInicial = (almoxarifado_inicial_nome && almoxarifado_inicial_nome.trim())
      ? almoxarifado_inicial_nome.trim()
      : 'Almoxarifado Central';

    if (useSupabase && supabase) {
      const { data: obra, error } = await supabase.from('obras').insert(payload).select().single();
      if (error) {
        if (isMissingTableError(error)) {
          throw new Error('Execute primeiro o script SQL config/supabase/multi_obras_almoxarifados.sql no Supabase para habilitar o cadastro de múltiplas obras.');
        }
        if (error.code === '23505') {
          throw new Error(`Já existe uma obra cadastrada com o código "${codFinal}".`);
        }
        throw new Error('Erro ao cadastrar obra no Supabase: ' + error.message);
      }

      // Cria o 1º almoxarifado da obra automaticamente
      const { data: almox } = await supabase.from('almoxarifados').insert({
        obra_id: obra.id,
        codigo: 'ALM-001',
        nome: nomeAlmoxInicial,
        responsavel: payload.responsavel,
        localizacao: payload.cidade_uf || 'Canteiro',
        status: 'ATIVO'
      }).select().single();

      invalidarCacheObras();
      return { ...obra, almoxarifados: almox ? [almox] : [] };
    }

    if (!db) throw new Error('Banco de dados não disponível.');

    try {
      const tx = db.transaction(() => {
        const resObra = db.prepare(`
          INSERT INTO obras (codigo, nome, cidade_uf, responsavel, status, observacoes)
          VALUES (@codigo, @nome, @cidade_uf, @responsavel, @status, @observacoes)
        `).run(payload);

        const obraId = resObra.lastInsertRowid;
        const resAlmox = db.prepare(`
          INSERT INTO almoxarifados (obra_id, codigo, nome, responsavel, localizacao, status)
          VALUES (?, 'ALM-001', ?, ?, ?, 'ATIVO')
        `).run(obraId, nomeAlmoxInicial, payload.responsavel, payload.cidade_uf || 'Canteiro');

        return {
          id: obraId,
          ...payload,
          almoxarifados: [{
            id: resAlmox.lastInsertRowid,
            obra_id: obraId,
            codigo: 'ALM-001',
            nome: nomeAlmoxInicial,
            responsavel: payload.responsavel,
            localizacao: payload.cidade_uf || 'Canteiro',
            status: 'ATIVO'
          }]
        };
      });

      return tx();
    } catch (err) {
      if (err.message.includes('UNIQUE constraint failed: obras.codigo')) {
        throw new Error(`Já existe uma obra cadastrada com o código "${codFinal}".`);
      }
      throw err;
    }
  }

  /**
   * Atualiza dados de uma obra
   */
  static async update(id, { codigo, nome, cidade_uf, responsavel, status, observacoes }) {
    if (!nome || !nome.trim()) throw new Error('O nome da obra é obrigatório.');

    const payload = {
      codigo: codigo ? codigo.trim().toUpperCase() : undefined,
      nome: nome.trim(),
      cidade_uf: cidade_uf ? cidade_uf.trim() : null,
      responsavel: responsavel ? responsavel.trim() : null,
      status: ['ATIVA', 'INATIVA', 'ENCERRADA'].includes(status) ? status : 'ATIVA',
      observacoes: observacoes ? observacoes.trim() : null
    };

    if (useSupabase && supabase) {
      const updateObj = { ...payload, atualizado_em: new Date().toISOString() };
      if (!updateObj.codigo) delete updateObj.codigo;
      const { data, error } = await supabase.from('obras').update(updateObj).eq('id', Number(id)).select();
      if (error) {
        if (isMissingTableError(error)) {
          throw new Error('Execute o script config/supabase/multi_obras_almoxarifados.sql no SQL Editor do Supabase antes de editar ou criar obras.');
        }
        throw new Error('Erro ao atualizar obra no Supabase: ' + error.message);
      }
      if (!data || data.length === 0) {
        throw new Error('Nenhuma obra foi alterada no Supabase (verifique se o script multi_obras_almoxarifados.sql foi executado e se o RLS da tabela public.obras está desativado).');
      }
      invalidarCacheObras();
      return data[0];
    }

    if (!db) throw new Error('Banco de dados não disponível.');

    const atual = db.prepare('SELECT * FROM obras WHERE id = ?').get(id);
    if (!atual) throw new Error('Obra não encontrada.');

    db.prepare(`
      UPDATE obras SET
        codigo = @codigo,
        nome = @nome,
        cidade_uf = @cidade_uf,
        responsavel = @responsavel,
        status = @status,
        observacoes = @observacoes,
        atualizado_em = datetime('now', 'localtime')
      WHERE id = @id
    `).run({
      id,
      codigo: payload.codigo || atual.codigo,
      nome: payload.nome,
      cidade_uf: payload.cidade_uf,
      responsavel: payload.responsavel,
      status: payload.status,
      observacoes: payload.observacoes
    });

    return this.findById(id);
  }

  /**
   * Adiciona um novo Almoxarifado dentro de uma Obra (cada obra pode ter 1 ou mais)
   */
  static async createAlmoxarifado({ obra_id, codigo, nome, responsavel, localizacao, status = 'ATIVO' }) {
    const obraId = parseInt(obra_id, 10);
    if (!obraId) throw new Error('Selecione a obra vinculada ao almoxarifado.');
    if (!nome || !nome.trim()) throw new Error('O nome do almoxarifado é obrigatório.');

    const obra = await this.findById(obraId);
    if (!obra) throw new Error('Obra informada não foi encontrada.');

    const proxNum = (obra.almoxarifados ? obra.almoxarifados.length : 0) + 1;
    const codFinal = (codigo && codigo.trim())
      ? codigo.trim().toUpperCase()
      : `ALM-${String(proxNum).padStart(3, '0')}`;

    const payload = {
      obra_id: obraId,
      codigo: codFinal,
      nome: nome.trim(),
      responsavel: responsavel ? responsavel.trim() : null,
      localizacao: localizacao ? localizacao.trim() : null,
      status: status === 'INATIVO' ? 'INATIVO' : 'ATIVO'
    };

    if (useSupabase && supabase) {
      const { data, error } = await supabase.from('almoxarifados').insert(payload).select().single();
      if (error) {
        if (error.code === '23505') {
          throw new Error(`Já existe um almoxarifado com o código "${codFinal}" nesta obra.`);
        }
        throw new Error('Erro ao cadastrar almoxarifado no Supabase: ' + error.message);
      }
      invalidarCacheObras();
      return data;
    }

    if (!db) throw new Error('Banco de dados não disponível.');

    try {
      const res = db.prepare(`
        INSERT INTO almoxarifados (obra_id, codigo, nome, responsavel, localizacao, status)
        VALUES (@obra_id, @codigo, @nome, @responsavel, @localizacao, @status)
      `).run(payload);
      return { id: res.lastInsertRowid, ...payload };
    } catch (err) {
      if (err.message.includes('UNIQUE constraint failed')) {
        throw new Error(`Já existe um almoxarifado com o código "${codFinal}" nesta obra.`);
      }
      throw err;
    }
  }

  /**
   * Atualiza um almoxarifado existente
   */
  static async updateAlmoxarifado(id, { codigo, nome, responsavel, localizacao, status }) {
    if (!nome || !nome.trim()) throw new Error('O nome do almoxarifado é obrigatório.');

    const payload = {
      codigo: codigo ? codigo.trim().toUpperCase() : undefined,
      nome: nome.trim(),
      responsavel: responsavel ? responsavel.trim() : null,
      localizacao: localizacao ? localizacao.trim() : null,
      status: status === 'INATIVO' ? 'INATIVO' : 'ATIVO'
    };

    if (useSupabase && supabase) {
      const updateObj = { ...payload, atualizado_em: new Date().toISOString() };
      if (!updateObj.codigo) delete updateObj.codigo;
      const { data, error } = await supabase.from('almoxarifados').update(updateObj).eq('id', Number(id)).select();
      if (error) {
        if (isMissingTableError(error)) {
          throw new Error('Execute o script config/supabase/multi_obras_almoxarifados.sql no SQL Editor do Supabase antes de editar almoxarifados.');
        }
        throw new Error('Erro ao atualizar almoxarifado no Supabase: ' + error.message);
      }
      if (!data || data.length === 0) {
        throw new Error('Nenhum almoxarifado foi alterado no Supabase (verifique se o RLS da tabela public.almoxarifados está desativado).');
      }
      invalidarCacheObras();
      return data[0];
    }

    if (!db) throw new Error('Banco de dados não disponível.');

    const atual = db.prepare('SELECT * FROM almoxarifados WHERE id = ?').get(id);
    if (!atual) throw new Error('Almoxarifado não encontrado.');

    db.prepare(`
      UPDATE almoxarifados SET
        codigo = @codigo,
        nome = @nome,
        responsavel = @responsavel,
        localizacao = @localizacao,
        status = @status,
        atualizado_em = datetime('now', 'localtime')
      WHERE id = @id
    `).run({
      id,
      codigo: payload.codigo || atual.codigo,
      nome: payload.nome,
      responsavel: payload.responsavel,
      localizacao: payload.localizacao,
      status: payload.status
    });

    return this.findAlmoxarifadoById(id);
  }

  /**
   * Resumo gerencial consolidado por Obra e por Almoxarifado (para o ADM Geral)
   */
  static async listarResumoConsolidado({ forceRefresh = false } = {}) {
    const Produto = require('./Produto');
    const Movimentacao = require('./Movimentacao');
    const Colaborador = require('./Colaborador');

    const [obras, produtos, emprestimos, colaboradores] = await Promise.all([
      this.listarComAlmoxarifados({ incluirInativas: true, forceRefresh }),
      Produto.findAll(),
      Movimentacao.findEmprestimosPendentes(),
      Colaborador.findAll()
    ]);

    const padrao = await this.getPadrao();

    const obrasEnriquecidas = obras.map(o => {
      const prodsObra = (produtos || []).filter(p => String(p.obra_id || padrao.obra_id) === String(o.id));
      const empsObra = (emprestimos || []).filter(e => String(e.obra_id || padrao.obra_id) === String(o.id));
      const colabsObra = (colaboradores || []).filter(c => String(c.obra_id || '') === String(o.id));

      const almoxarifadosEnriquecidos = (o.almoxarifados || []).map(a => {
        const prodsAlm = prodsObra.filter(p => String(p.almoxarifado_id || padrao.almoxarifado_id) === String(a.id));
        const empsAlm = empsObra.filter(e => String(e.almoxarifado_id || padrao.almoxarifado_id) === String(a.id));

        return {
          ...a,
          totalItens: prodsAlm.length,
          totalUnidades: prodsAlm.reduce((acc, p) => acc + Number(p.quantidade || 0), 0),
          itensZerados: prodsAlm.filter(p => Number(p.quantidade || 0) === 0).length,
          itensBaixo: prodsAlm.filter(p => Number(p.quantidade || 0) > 0 && Number(p.quantidade || 0) <= Number(p.estoque_minimo || 0)).length,
          cautelasAbertas: empsAlm.reduce((acc, e) => acc + Number(e.quantidade || 0), 0)
        };
      });

      return {
        ...o,
        almoxarifados: almoxarifadosEnriquecidos,
        totalItens: prodsObra.length,
        totalUnidades: prodsObra.reduce((acc, p) => acc + Number(p.quantidade || 0), 0),
        itensZerados: prodsObra.filter(p => Number(p.quantidade || 0) === 0).length,
        itensBaixo: prodsObra.filter(p => Number(p.quantidade || 0) > 0 && Number(p.quantidade || 0) <= Number(p.estoque_minimo || 0)).length,
        cautelasAbertas: empsObra.reduce((acc, e) => acc + Number(e.quantidade || 0), 0),
        usuariosVinculados: colabsObra.length
      };
    });

    const totaisEmpresa = {
      totalObrasAtivas: obrasEnriquecidas.filter(o => o.status === 'ATIVA').length,
      totalAlmoxarifadosAtivos: obrasEnriquecidas.reduce((acc, o) => acc + o.almoxarifados.filter(a => a.status === 'ATIVO').length, 0),
      totalItens: (produtos || []).length,
      totalUnidades: (produtos || []).reduce((acc, p) => acc + Number(p.quantidade || 0), 0),
      totalCautelasAbertas: (emprestimos || []).reduce((acc, e) => acc + Number(e.quantidade || 0), 0),
      migracaoPendente: obras.some(o => o._migracaoPendente),
      erroDiagnostico: (obras.find(o => o._erroDiagnostico) || {})._erroDiagnostico || null
    };

    return { obras: obrasEnriquecidas, totaisEmpresa };
  }

  /**
   * Transfere saldo de um item de um Almoxarifado/Obra para outro Almoxarifado/Obra com rastreabilidade completa
   */
  static async transferirEstoque({ produto_origem_id, almoxarifado_destino_id, quantidade, responsavel, motivo, documento_ref }) {
    const Produto = require('./Produto');
    const Movimentacao = require('./Movimentacao');

    const qtd = parseInt(quantidade, 10);
    if (!qtd || qtd <= 0) throw new Error('Informe uma quantidade válida maior que zero para transferência.');

    const prodOrigem = await Produto.findById(parseInt(produto_origem_id, 10));
    if (!prodOrigem) throw new Error('Produto de origem não encontrado.');

    if (Number(prodOrigem.quantidade || 0) < qtd) {
      throw new Error(`Saldo insuficiente para transferência: "${prodOrigem.nome}" possui apenas ${prodOrigem.quantidade} ${prodOrigem.unidade_medida || 'UN'}.`);
    }

    const almoxDestino = await this.findAlmoxarifadoById(parseInt(almoxarifado_destino_id, 10));
    if (!almoxDestino) throw new Error('Almoxarifado de destino não encontrado.');

    const padrao = await this.getPadrao();
    const origemAlmoxId = Number(prodOrigem.almoxarifado_id || padrao.almoxarifado_id);
    if (String(origemAlmoxId) === String(almoxDestino.id)) {
      throw new Error('O almoxarifado de destino precisa ser diferente do almoxarifado de origem.');
    }

    const almoxOrigem = await this.findAlmoxarifadoById(origemAlmoxId);
    const labelOrigem = almoxOrigem ? `${almoxOrigem.obra_nome} › ${almoxOrigem.nome}` : 'Almoxarifado Origem';
    const labelDestino = `${almoxDestino.obra_nome} › ${almoxDestino.nome}`;
    const docFinal = (documento_ref && documento_ref.trim()) ? documento_ref.trim() : `TRANSF-${Date.now().toString().slice(-6)}`;
    const respFinal = (responsavel && responsavel.trim()) ? responsavel.trim() : 'ADM Geral';
    const motivoExtra = motivo && motivo.trim() ? ` — ${motivo.trim()}` : '';

    // 1. Dá saída no almoxarifado de origem
    await Movimentacao.registrar({
      produto_id: prodOrigem.id,
      tipo: 'SAIDA',
      quantidade: qtd,
      colaborador: `Transferência p/ ${labelDestino}`,
      responsavel: respFinal,
      motivo: `Transferência enviada para ${labelDestino}${motivoExtra}`,
      documento_ref: docFinal,
      obra_id: Number(prodOrigem.obra_id || padrao.obra_id),
      almoxarifado_id: origemAlmoxId
    });

    // 2. Localiza ou cria o produto no almoxarifado de destino
    const prodsDestino = await Produto.findAll({ almoxarifado_id: almoxDestino.id });
    let prodDestino = prodsDestino.find(p =>
      (prodOrigem.sku && p.sku && p.sku.trim().toUpperCase() === prodOrigem.sku.trim().toUpperCase()) ||
      (prodOrigem.nome && p.nome && p.nome.trim().toLowerCase() === prodOrigem.nome.trim().toLowerCase())
    );

    if (!prodDestino) {
      const novoId = await Produto.create({
        sku: prodOrigem.sku || Produto.gerarSku(prodOrigem.categoria),
        nome: prodOrigem.nome,
        categoria: prodOrigem.categoria,
        marca: prodOrigem.marca,
        unidade_medida: prodOrigem.unidade_medida,
        quantidade: 0,
        estoque_minimo: prodOrigem.estoque_minimo || 0,
        preco_unitario: prodOrigem.preco_unitario || 0,
        localizacao: prodOrigem.localizacao,
        tamanho: prodOrigem.tamanho,
        cor: prodOrigem.cor,
        peso: prodOrigem.peso,
        numero_serie: prodOrigem.numero_serie,
        ca: prodOrigem.ca,
        patrimonio: prodOrigem.patrimonio,
        tag: prodOrigem.tag,
        observacao: prodOrigem.observacao,
        condicao: prodOrigem.condicao || 'NOVO',
        obra_id: Number(almoxDestino.obra_id),
        almoxarifado_id: Number(almoxDestino.id)
      });
      prodDestino = await Produto.findById(novoId);
    }

    // 3. Registra entrada no almoxarifado de destino
    await Movimentacao.registrar({
      produto_id: prodDestino.id,
      tipo: 'ENTRADA',
      quantidade: qtd,
      colaborador: `Transferência de ${labelOrigem}`,
      responsavel: respFinal,
      motivo: `Transferência recebida de ${labelOrigem}${motivoExtra}`,
      documento_ref: docFinal,
      obra_id: Number(almoxDestino.obra_id),
      almoxarifado_id: Number(almoxDestino.id)
    });

    return {
      produto: prodOrigem.nome,
      quantidade: qtd,
      unidade: prodOrigem.unidade_medida || 'UN',
      origem: labelOrigem,
      destino: labelDestino,
      documento_ref: docFinal
    };
  }
}

module.exports = Obra;
