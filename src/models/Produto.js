const db = require('../../config/database');
const { supabase } = require('../../config/supabase');
const Obra = require('./Obra');

const isVercel = !!process.env.VERCEL;
const isSupabaseDriver = process.env.DB_DRIVER === 'supabase';
const useSupabase = isVercel || isSupabaseDriver;

function enriquecerProdutoComObra(p, { obraById, almoxById, padrao }) {
  const oid = p.obra_id ? Number(p.obra_id) : padrao.obra_id;
  const aid = p.almoxarifado_id ? Number(p.almoxarifado_id) : padrao.almoxarifado_id;
  const obraObj = obraById.get(String(oid)) || padrao.obra;
  const almoxObj = almoxById.get(String(aid)) || padrao.almoxarifado;
  return {
    ...p,
    obra_id: oid,
    almoxarifado_id: aid,
    obra_nome: obraObj ? obraObj.nome : 'Obra Principal',
    obra_codigo: obraObj ? obraObj.codigo : 'OBR-001',
    almoxarifado_nome: almoxObj ? almoxObj.nome : 'Almoxarifado Central',
    almoxarifado_codigo: almoxObj ? almoxObj.codigo : 'ALM-001'
  };
}

class Produto {
  /**
   * Padroniza variações de nome de categoria (evita duplicidades como "EPI/Segurança" vs "EPI / Segurança")
   */
  static normalizarCategoria(categoria) {
    const raw = String(categoria || '').replace(/\s+/g, ' ').trim();
    if (!raw) return 'Outros';
    const compact = raw.toLowerCase().replace(/\s+/g, '');
    if (compact === 'epi/segurança' || compact === 'epi/seguranca') {
      return 'EPI / Segurança';
    }
    return raw;
  }

  /**
   * Lista todos os produtos com filtros opcionais (incluindo escopo Multi-Obras / Multi-Almoxarifados)
   */
  static async findAll({ busca, categoria, status, obra_id, almoxarifado_id } = {}) {
    const catFiltroNorm = categoria && categoria.trim() ? Produto.normalizarCategoria(categoria) : '';
    const [{ obraById, almoxById }, padrao] = await Promise.all([Obra.getMapas(), Obra.getPadrao()]);

    if (useSupabase && supabase) {
      let q = supabase.from('produtos').select('*');

      if (busca && busca.trim()) {
        const b = busca.trim();
        q = q.or(`nome.ilike.%${b}%,sku.ilike.%${b}%,marca.ilike.%${b}%,tag.ilike.%${b}%,patrimonio.ilike.%${b}%,ca.ilike.%${b}%,localizacao.ilike.%${b}%,numero_serie.ilike.%${b}%,observacao.ilike.%${b}%,condicao.ilike.%${b}%`);
      }

      if (catFiltroNorm) {
        if (catFiltroNorm === 'EPI / Segurança') {
          q = q.in('categoria', ['EPI / Segurança', 'EPI/Segurança', 'EPI/Seguranca', 'EPI / Seguranca']);
        } else {
          q = q.eq('categoria', catFiltroNorm);
        }
      }

      const { data, error } = await q.order('id', { ascending: false });
      if (error) {
        console.error('Erro ao buscar produtos no Supabase:', error);
        return [];
      }

      let list = (data || []).map(p => enriquecerProdutoComObra({
        ...p,
        categoria: Produto.normalizarCategoria(p.categoria),
        status_estoque: Number(p.quantidade) === 0 ? 'CRITICO' : (Number(p.quantidade) <= Number(p.estoque_minimo) ? 'BAIXO' : 'NORMAL')
      }, { obraById, almoxById, padrao }));

      if (obra_id) {
        list = list.filter(p => String(p.obra_id) === String(obra_id));
      }
      if (almoxarifado_id) {
        list = list.filter(p => String(p.almoxarifado_id) === String(almoxarifado_id));
      }
      if (status) {
        list = list.filter(p => p.status_estoque === status);
      }

      return list;
    }

    // Modo SQLite Local
    if (!db) return [];

    let sql = `
      SELECT 
        p.*,
        CASE 
          WHEN p.quantidade = 0 THEN 'CRITICO'
          WHEN p.quantidade <= p.estoque_minimo THEN 'BAIXO'
          ELSE 'NORMAL'
        END as status_estoque
      FROM produtos p
      WHERE 1=1
    `;
    const params = {};

    if (busca && busca.trim()) {
      sql += ` AND (
        p.nome LIKE @busca 
        OR p.sku LIKE @busca 
        OR p.marca LIKE @busca
        OR p.localizacao LIKE @busca
        OR p.tag LIKE @busca
        OR p.patrimonio LIKE @busca
        OR p.numero_serie LIKE @busca
        OR p.ca LIKE @busca
        OR p.observacao LIKE @busca
        OR p.condicao LIKE @busca
      )`;
      params.busca = `%${busca.trim()}%`;
    }

    if (catFiltroNorm) {
      if (catFiltroNorm === 'EPI / Segurança') {
        sql += ` AND REPLACE(LOWER(TRIM(p.categoria)), ' ', '') IN ('epi/segurança', 'epi/seguranca')`;
      } else {
        sql += ` AND p.categoria = @categoria`;
        params.categoria = catFiltroNorm;
      }
    }

    if (obra_id) {
      sql += ` AND COALESCE(p.obra_id, @padrao_obra) = @obra_id`;
      params.obra_id = parseInt(obra_id, 10);
      params.padrao_obra = padrao.obra_id;
    }

    if (almoxarifado_id) {
      sql += ` AND COALESCE(p.almoxarifado_id, @padrao_almox) = @almoxarifado_id`;
      params.almoxarifado_id = parseInt(almoxarifado_id, 10);
      params.padrao_almox = padrao.almoxarifado_id;
    }

    if (status) {
      if (status === 'NORMAL') {
        sql += ` AND p.quantidade > p.estoque_minimo`;
      } else if (status === 'BAIXO') {
        sql += ` AND p.quantidade > 0 AND p.quantidade <= p.estoque_minimo`;
      } else if (status === 'CRITICO') {
        sql += ` AND p.quantidade = 0`;
      }
    }

    sql += ` ORDER BY p.id DESC`;

    return db.prepare(sql).all(params).map(p => enriquecerProdutoComObra({
      ...p,
      categoria: Produto.normalizarCategoria(p.categoria)
    }, { obraById, almoxById, padrao }));
  }

  /**
   * Busca um produto por ID
   */
  static async findById(id) {
    const [{ obraById, almoxById }, padrao] = await Promise.all([Obra.getMapas(), Obra.getPadrao()]);

    if (useSupabase && supabase) {
      const { data, error } = await supabase.from('produtos').select('*').eq('id', id).maybeSingle();
      if (error || !data) return null;
      return enriquecerProdutoComObra({
        ...data,
        categoria: Produto.normalizarCategoria(data.categoria),
        status_estoque: Number(data.quantidade) === 0 ? 'CRITICO' : (Number(data.quantidade) <= Number(data.estoque_minimo) ? 'BAIXO' : 'NORMAL')
      }, { obraById, almoxById, padrao });
    }

    if (!db) return null;

    const sql = `
      SELECT 
        p.*,
        CASE 
          WHEN p.quantidade = 0 THEN 'CRITICO'
          WHEN p.quantidade <= p.estoque_minimo THEN 'BAIXO'
          ELSE 'NORMAL'
        END as status_estoque
      FROM produtos p
      WHERE p.id = ?
    `;
    const prod = db.prepare(sql).get(id);
    if (!prod) return null;
    return enriquecerProdutoComObra({
      ...prod,
      categoria: Produto.normalizarCategoria(prod.categoria)
    }, { obraById, almoxById, padrao });
  }

  /**
   * Busca produto por código SKU (respeitando escopo do almoxarifado se informado)
   */
  static async findBySku(sku, { almoxarifado_id } = {}) {
    if (!sku) return null;

    if (useSupabase && supabase) {
      let q = supabase.from('produtos').select('*').ilike('sku', sku.trim());
      if (almoxarifado_id) q = q.eq('almoxarifado_id', parseInt(almoxarifado_id, 10));
      const { data } = await q.limit(1);
      return (data && data.length > 0) ? data[0] : null;
    }

    if (!db) return null;
    if (almoxarifado_id) {
      return db.prepare('SELECT * FROM produtos WHERE UPPER(sku) = UPPER(?) AND almoxarifado_id = ?').get(sku, parseInt(almoxarifado_id, 10));
    }
    return db.prepare('SELECT * FROM produtos WHERE UPPER(sku) = UPPER(?)').get(sku);
  }

  /**
   * Busca produto por nome exato (case-insensitive e sem espaços extras nas pontas)
   */
  static async findByNomeExato(nome) {
    if (!nome || !nome.trim()) return null;
    const nomeTrim = nome.trim();

    if (useSupabase && supabase) {
      const { data } = await supabase
        .from('produtos')
        .select('*')
        .ilike('nome', nomeTrim)
        .limit(1);
      return (data && data.length > 0) ? data[0] : null;
    }

    if (!db) return null;
    return db.prepare('SELECT * FROM produtos WHERE UPPER(TRIM(nome)) = UPPER(?)').get(nomeTrim);
  }

  /**
   * Busca produtos com nomes parecidos/similares para autocomplete
   */
  static async buscarSimilares(termo, limite = 6) {
    if (!termo || !termo.trim()) return [];
    const t = termo.trim();

    if (useSupabase && supabase) {
      const { data } = await supabase
        .from('produtos')
        .select('id, sku, nome, categoria, marca, quantidade, unidade_medida, estoque_minimo')
        .ilike('nome', `%${t}%`)
        .order('id', { ascending: false })
        .limit(limite);
      return data || [];
    }

    if (!db) return [];
    return db.prepare(`
      SELECT id, sku, nome, categoria, marca, quantidade, unidade_medida, estoque_minimo
      FROM produtos 
      WHERE nome LIKE @t
      ORDER BY id DESC 
      LIMIT @limite
    `).all({ t: `%${t}%`, limite });
  }

  /**
   * Cadastra um novo produto vinculado à Obra / Almoxarifado
   */
  static async create(dados) {
    const padrao = await Obra.getPadrao();
    let almoxId = dados.almoxarifado_id ? parseInt(dados.almoxarifado_id, 10) : null;
    let obraId = dados.obra_id ? parseInt(dados.obra_id, 10) : null;

    if (almoxId && !obraId) {
      const almObj = await Obra.findAlmoxarifadoById(almoxId);
      if (almObj) obraId = Number(almObj.obra_id);
    }
    if (!obraId) obraId = padrao.obra_id;
    if (!almoxId) {
      const obraObj = await Obra.findById(obraId);
      almoxId = (obraObj && obraObj.almoxarifados && obraObj.almoxarifados[0])
        ? Number(obraObj.almoxarifados[0].id)
        : padrao.almoxarifado_id;
    }

    const nomeFormatado = dados.nome && dados.nome.trim() ? dados.nome.trim() : 'Item sem descrição';
    const skuFormatado = dados.sku && dados.sku.trim() 
      ? dados.sku.trim().toUpperCase() 
      : Produto.gerarSku(dados.categoria);

    const payload = {
      sku: skuFormatado,
      nome: nomeFormatado,
      categoria: Produto.normalizarCategoria(dados.categoria),
      marca: dados.marca && dados.marca.trim() ? dados.marca.trim() : null,
      unidade_medida: dados.unidade_medida && dados.unidade_medida.trim() ? dados.unidade_medida.trim().toUpperCase() : 'UN',
      quantidade: parseInt(dados.quantidade, 10) || 0,
      estoque_minimo: parseInt(dados.estoque_minimo, 10) || 0,
      preco_unitario: parseFloat(dados.preco_unitario) || 0.0,
      localizacao: dados.localizacao && dados.localizacao.trim() ? dados.localizacao.trim() : null,
      tamanho: dados.tamanho && dados.tamanho.trim() ? dados.tamanho.trim() : null,
      cor: dados.cor && dados.cor.trim() ? dados.cor.trim() : null,
      peso: dados.peso && dados.peso.trim() ? dados.peso.trim() : null,
      numero_serie: dados.numero_serie && dados.numero_serie.trim() ? dados.numero_serie.trim() : null,
      ca: dados.ca && dados.ca.trim() ? dados.ca.trim() : null,
      patrimonio: dados.patrimonio && dados.patrimonio.trim() ? dados.patrimonio.trim() : null,
      tag: dados.tag && dados.tag.trim() ? dados.tag.trim().toUpperCase() : null,
      observacao: dados.observacao && dados.observacao.trim() ? dados.observacao.trim() : null,
      condicao: dados.condicao && dados.condicao.trim() ? dados.condicao.trim().toUpperCase() : 'NOVO',
      obra_id: obraId,
      almoxarifado_id: almoxId
    };

    if (useSupabase && supabase) {
      let { data, error } = await supabase.from('produtos').insert(payload).select().single();
      if (error && (String(error.message || '').includes('column') || error.code === 'PGRST204')) {
        const { obra_id: _o, almoxarifado_id: _a, ...legacyPayload } = payload;
        ({ data, error } = await supabase.from('produtos').insert(legacyPayload).select().single());
      }
      if (error) throw new Error('Falha ao cadastrar no Supabase: ' + error.message);
      return data.id;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    const stmt = db.prepare(`
      INSERT INTO produtos (
        sku, nome, categoria, marca, unidade_medida, quantidade, 
        estoque_minimo, preco_unitario, localizacao,
        tamanho, cor, peso, numero_serie, ca, patrimonio, tag, observacao, condicao,
        obra_id, almoxarifado_id
      ) VALUES (
        @sku, @nome, @categoria, @marca, @unidade_medida, @quantidade, 
        @estoque_minimo, @preco_unitario, @localizacao,
        @tamanho, @cor, @peso, @numero_serie, @ca, @patrimonio, @tag, @observacao, @condicao,
        @obra_id, @almoxarifado_id
      )
    `);

    const result = stmt.run(payload);
    return result.lastInsertRowid;
  }

  /**
   * Atualiza um produto existente
   */
  static async update(id, dados) {
    const nomeFormatado = dados.nome && dados.nome.trim() ? dados.nome.trim() : 'Item sem descrição';
    const payload = {
      sku: dados.sku && dados.sku.trim() ? dados.sku.trim().toUpperCase() : dados.sku_atual,
      nome: nomeFormatado,
      categoria: Produto.normalizarCategoria(dados.categoria),
      marca: dados.marca && dados.marca.trim() ? dados.marca.trim() : null,
      unidade_medida: dados.unidade_medida && dados.unidade_medida.trim() ? dados.unidade_medida.trim().toUpperCase() : 'UN',
      quantidade: parseInt(dados.quantidade, 10) || 0,
      estoque_minimo: parseInt(dados.estoque_minimo, 10) || 0,
      preco_unitario: parseFloat(dados.preco_unitario) || 0.0,
      localizacao: dados.localizacao && dados.localizacao.trim() ? dados.localizacao.trim() : null,
      tamanho: dados.tamanho && dados.tamanho.trim() ? dados.tamanho.trim() : null,
      cor: dados.cor && dados.cor.trim() ? dados.cor.trim() : null,
      peso: dados.peso && dados.peso.trim() ? dados.peso.trim() : null,
      numero_serie: dados.numero_serie && dados.numero_serie.trim() ? dados.numero_serie.trim() : null,
      ca: dados.ca && dados.ca.trim() ? dados.ca.trim() : null,
      patrimonio: dados.patrimonio && dados.patrimonio.trim() ? dados.patrimonio.trim() : null,
      tag: dados.tag && dados.tag.trim() ? dados.tag.trim().toUpperCase() : null,
      observacao: dados.observacao !== undefined ? (dados.observacao && dados.observacao.trim() ? dados.observacao.trim() : null) : (dados.observacao_atual || null),
      condicao: dados.condicao && dados.condicao.trim() ? dados.condicao.trim().toUpperCase() : (dados.condicao_atual || 'NOVO')
    };

    if (dados.almoxarifado_id) {
      const almObj = await Obra.findAlmoxarifadoById(parseInt(dados.almoxarifado_id, 10));
      if (almObj) {
        payload.almoxarifado_id = Number(almObj.id);
        payload.obra_id = Number(almObj.obra_id);
      }
    } else if (dados.obra_id) {
      payload.obra_id = parseInt(dados.obra_id, 10);
    }

    if (useSupabase && supabase) {
      let { error } = await supabase.from('produtos').update(payload).eq('id', id);
      if (error && (String(error.message || '').includes('column') || error.code === 'PGRST204')) {
        const { obra_id: _o, almoxarifado_id: _a, ...legacyPayload } = payload;
        ({ error } = await supabase.from('produtos').update(legacyPayload).eq('id', id));
      }
      if (error) throw new Error('Falha ao atualizar no Supabase: ' + error.message);
      return true;
    }

    if (!db) throw new Error('Banco de dados não disponível');

    const extraObraSql = payload.almoxarifado_id ? ', obra_id = @obra_id, almoxarifado_id = @almoxarifado_id' : (payload.obra_id ? ', obra_id = @obra_id' : '');
    const stmt = db.prepare(`
      UPDATE produtos SET
        sku = @sku,
        nome = @nome,
        categoria = @categoria,
        marca = @marca,
        unidade_medida = @unidade_medida,
        quantidade = @quantidade,
        estoque_minimo = @estoque_minimo,
        preco_unitario = @preco_unitario,
        localizacao = @localizacao,
        tamanho = @tamanho,
        cor = @cor,
        peso = @peso,
        numero_serie = @numero_serie,
        ca = @ca,
        patrimonio = @patrimonio,
        tag = @tag,
        observacao = @observacao,
        condicao = @condicao
        ${extraObraSql},
        atualizado_em = datetime('now', 'localtime')
      WHERE id = @id
    `);

    return stmt.run({ id, ...payload });
  }

  /**
   * Remove um produto pelo ID
   */
  static async delete(id) {
    if (useSupabase && supabase) {
      const { error } = await supabase.from('produtos').delete().eq('id', id);
      if (error) throw new Error('Falha ao excluir no Supabase: ' + error.message);
      return true;
    }

    if (!db) throw new Error('Banco de dados não disponível');
    return db.prepare('DELETE FROM produtos WHERE id = ?').run(id);
  }

  /**
   * Retorna estatísticas gerais do inventário (respeitando escopo Obra / Almoxarifado)
   */
  static async getEstatisticas({ obra_id, almoxarifado_id } = {}) {
    const lista = await this.findAll({ obra_id, almoxarifado_id });
    return {
      total_itens: lista.length,
      total_unidades: lista.reduce((acc, p) => acc + Number(p.quantidade || 0), 0),
      valor_patrimonial: lista.reduce((acc, p) => acc + (Number(p.quantidade || 0) * Number(p.preco_unitario || 0)), 0),
      inStockCount: lista.filter(p => Number(p.quantidade || 0) > Number(p.estoque_minimo || 0)).length,
      lowStockCount: lista.filter(p => Number(p.quantidade || 0) > 0 && Number(p.quantidade || 0) <= Number(p.estoque_minimo || 0)).length,
      outOfStockCount: lista.filter(p => Number(p.quantidade || 0) === 0).length
    };
  }

  /**
   * Retorna lista de categorias cadastradas, sempre incluindo "Outros"
   */
  static async getCategorias({ obra_id, almoxarifado_id } = {}) {
    const categoriasBase = [
      'Ferramentas',
      'Consumíveis',
      'EPI / Segurança',
      'Elétrica e TI',
      'Hidráulica',
      'Pintura e Acabamento',
      'Suprimentos'
    ];

    const lista = await this.findAll({ obra_id, almoxarifado_id });
    const doBanco = lista
      .map(p => Produto.normalizarCategoria(p.categoria))
      .filter(c => c && c !== 'Outros');
    const todas = Array.from(new Set([...categoriasBase, ...doBanco]));
    return [...todas, 'Outros'];
  }

  /**
   * Gerador automático de SKU
   */
  static gerarSku(categoria = 'GER') {
    const prefixo = categoria ? categoria.substring(0, 3).toUpperCase().replace(/[^A-Z]/g, 'ITM') : 'ITM';
    const randomNum = Math.floor(1000 + Math.random() * 9000);
    return `${prefixo}-${randomNum}`;
  }
}

module.exports = Produto;
