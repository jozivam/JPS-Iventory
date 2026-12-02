const db = require('../../config/database');
const { supabase } = require('../../config/supabase');
const isSupabase = process.env.DB_DRIVER === 'supabase' || !!process.env.VERCEL || !db;
const Obra = require('./Obra');

function isTabelaAusenteError(err) {
  if (!err) return false;
  const msg = String(err.message || err.details || err.hint || '').toLowerCase();
  const code = String(err.code || '').toUpperCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

function normTexto(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getHojeYMD() {
  const agora = new Date();
  const appTz = process.env.APP_TIMEZONE || 'America/Cuiaba';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: appTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(agora);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (_) {}
  const y = agora.getFullYear();
  const m = String(agora.getMonth() + 1).padStart(2, '0');
  const d = String(agora.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const PRIORIDADES_VALIDAS = ['BAIXA', 'NORMAL', 'ALTA', 'URGENTE'];
const STATUS_VALIDOS = ['RASCUNHO', 'ENVIADA', 'APROVADA', 'COMPRADA', 'RECEBIDA_PARCIAL', 'RECEBIDA', 'CANCELADA'];

class RequisicaoCompra {
  static getHojeYMD() {
    return getHojeYMD();
  }

  /**
   * Gera número padrão no formato oficial do formulário (ex: REQ-2026-1201, REQ-2026-1201-02)
   */
  static async gerarProximoNumero(dataSolicitacao = null) {
    const ymd = (dataSolicitacao && /^\d{4}-\d{2}-\d{2}$/.test(dataSolicitacao))
      ? dataSolicitacao
      : getHojeYMD();
    const [ano, mes, dia] = ymd.split('-');
    const base = `REQ-${ano}-${mes}${dia}`;

    let existentes = [];
    try {
      if (isSupabase && supabase) {
        const { data, error } = await supabase
          .from('requisicoes_compra')
          .select('numero')
          .ilike('numero', `${base}%`);
        if (!error && Array.isArray(data)) {
          existentes = data.map(r => String(r.numero || '').toUpperCase());
        }
      } else if (db) {
        const rows = db.prepare('SELECT numero FROM requisicoes_compra WHERE numero LIKE ?').all(`${base}%`);
        existentes = rows.map(r => String(r.numero || '').toUpperCase());
      }
    } catch (_) {
      return base;
    }

    if (!existentes.includes(base.toUpperCase())) return base;

    let seq = 2;
    while (seq < 100) {
      const candidato = `${base}-${String(seq).padStart(2, '0')}`;
      if (!existentes.includes(candidato.toUpperCase())) return candidato;
      seq++;
    }
    return `${base}-${Date.now().toString().slice(-4)}`;
  }

  static async _mapearObras() {
    const obras = await Obra.listarComAlmoxarifados({ incluirInativas: true });
    const obraMap = new Map();
    const almoxMap = new Map();
    (obras || []).forEach(o => {
      obraMap.set(String(o.id), o.nome);
      (o.almoxarifados || []).forEach(a => almoxMap.set(String(a.id), a.nome));
    });
    return { obraMap, almoxMap };
  }

  /**
   * Lista todas as requisições de compra com seus itens aninhados e filtros aplicados
   */
  static async listar(filtros = {}, escopo = {}) {
    const { obraMap, almoxMap } = await this._mapearObras();
    let headers = [];
    let allItens = [];

    if (isSupabase && supabase) {
      let query = supabase
        .from('requisicoes_compra')
        .select('*')
        .order('data_solicitacao', { ascending: false })
        .order('id', { ascending: false });

      if (escopo && escopo.almoxarifado_id) {
        query = query.eq('almoxarifado_id', escopo.almoxarifado_id);
      } else if (escopo && escopo.obra_id) {
        query = query.eq('obra_id', escopo.obra_id);
      }

      const { data: reqData, error: reqErr } = await query;
      if (reqErr) {
        if (isTabelaAusenteError(reqErr)) {
          return { tabelaAusente: true, requisicoes: [] };
        }
        throw reqErr;
      }
      headers = reqData || [];

      if (headers.length > 0) {
        const ids = headers.map(h => h.id);
        const { data: itensData, error: itensErr } = await supabase
          .from('requisicoes_compra_itens')
          .select('*')
          .in('requisicao_compra_id', ids)
          .order('ordem', { ascending: true })
          .order('id', { ascending: true });
        if (itensErr && !isTabelaAusenteError(itensErr)) throw itensErr;
        allItens = itensData || [];
      }
    } else if (db) {
      let sql = 'SELECT * FROM requisicoes_compra WHERE 1=1';
      const params = [];
      if (escopo && escopo.almoxarifado_id) {
        sql += ' AND almoxarifado_id = ?';
        params.push(escopo.almoxarifado_id);
      } else if (escopo && escopo.obra_id) {
        sql += ' AND obra_id = ?';
        params.push(escopo.obra_id);
      }
      sql += ' ORDER BY data_solicitacao DESC, id DESC';
      headers = db.prepare(sql).all(...params);

      if (headers.length > 0) {
        allItens = db.prepare(`
          SELECT * FROM requisicoes_compra_itens
          ORDER BY requisicao_compra_id ASC, ordem ASC, id ASC
        `).all();
      }
    }

    const itensPorReq = new Map();
    for (const it of allItens) {
      const rid = String(it.requisicao_compra_id);
      if (!itensPorReq.has(rid)) itensPorReq.set(rid, []);
      itensPorReq.get(rid).push({
        ...it,
        quantidade_solicitada: Number(it.quantidade_solicitada || 0),
        quantidade_estoque: Number(it.quantidade_estoque || 0),
        quantidade_recebida: Number(it.quantidade_recebida || 0)
      });
    }

    let lista = headers.map(h => {
      const itens = itensPorReq.get(String(h.id)) || [];
      const totalUnidades = itens.reduce((acc, it) => acc + Number(it.quantidade_solicitada || 0), 0);
      return {
        ...h,
        obra_nome: h.obra_id ? (obraMap.get(String(h.obra_id)) || '') : '',
        almoxarifado_nome: h.almoxarifado_id ? (almoxMap.get(String(h.almoxarifado_id)) || '') : '',
        itens,
        total_itens: itens.length,
        total_unidades: totalUnidades
      };
    });

    // Filtros em memória (rápidos e insensíveis a acentos)
    if (filtros.status && filtros.status !== 'TODOS') {
      lista = lista.filter(r => r.status === filtros.status);
    }
    if (filtros.prioridade && filtros.prioridade !== 'TODAS') {
      lista = lista.filter(r => r.prioridade === filtros.prioridade);
    }
    if (filtros.busca && String(filtros.busca).trim()) {
      const q = normTexto(filtros.busca);
      lista = lista.filter(r => {
        const textoCab = normTexto([
          r.numero,
          r.solicitante,
          r.setor,
          r.centro_custo,
          r.numero_pedido_erp,
          r.fornecedor,
          r.obra_nome,
          r.observacoes
        ].join(' '));
        if (textoCab.includes(q)) return true;
        return r.itens.some(it =>
          normTexto(`${it.codigo_item || ''} ${it.descricao || ''} ${it.justificativa || ''}`).includes(q)
        );
      });
    }

    return { tabelaAusente: false, requisicoes: lista };
  }

  /**
   * Busca uma requisição de compra completa por ID (incluindo itens)
   */
  static async findById(id) {
    const idNum = parseInt(id, 10);
    if (!idNum) return null;

    const { obraMap, almoxMap } = await this._mapearObras();
    let header = null;
    let itens = [];

    if (isSupabase && supabase) {
      const { data, error } = await supabase
        .from('requisicoes_compra')
        .select('*')
        .eq('id', idNum)
        .maybeSingle();
      if (error) {
        if (isTabelaAusenteError(error)) return null;
        throw error;
      }
      header = data;
      if (!header) return null;

      const { data: itensData, error: itensErr } = await supabase
        .from('requisicoes_compra_itens')
        .select('*')
        .eq('requisicao_compra_id', idNum)
        .order('ordem', { ascending: true })
        .order('id', { ascending: true });
      if (itensErr) throw itensErr;
      itens = itensData || [];
    } else if (db) {
      header = db.prepare('SELECT * FROM requisicoes_compra WHERE id = ?').get(idNum);
      if (!header) return null;
      itens = db.prepare(`
        SELECT * FROM requisicoes_compra_itens
        WHERE requisicao_compra_id = ?
        ORDER BY ordem ASC, id ASC
      `).all(idNum);
    }

    const itensNorm = (itens || []).map(it => ({
      ...it,
      quantidade_solicitada: Number(it.quantidade_solicitada || 0),
      quantidade_estoque: Number(it.quantidade_estoque || 0),
      quantidade_recebida: Number(it.quantidade_recebida || 0)
    }));

    return {
      ...header,
      obra_nome: header.obra_id ? (obraMap.get(String(header.obra_id)) || '') : '',
      almoxarifado_nome: header.almoxarifado_id ? (almoxMap.get(String(header.almoxarifado_id)) || '') : '',
      itens: itensNorm,
      total_itens: itensNorm.length,
      total_unidades: itensNorm.reduce((acc, it) => acc + it.quantidade_solicitada, 0)
    };
  }

  static _normalizarItens(itensRaw = []) {
    return (Array.isArray(itensRaw) ? itensRaw : [])
      .map((it, idx) => ({
        produto_id: it.produto_id ? parseInt(it.produto_id, 10) || null : null,
        codigo_item: String(it.codigo_item || '').trim().toUpperCase(),
        descricao: String(it.descricao || '').trim(),
        unidade: String(it.unidade || 'UN').trim().toUpperCase() || 'UN',
        quantidade_solicitada: Math.max(0.01, Number(String(it.quantidade_solicitada || 1).replace(',', '.')) || 1),
        quantidade_estoque: Math.max(0, Number(String(it.quantidade_estoque || 0).replace(',', '.')) || 0),
        quantidade_recebida: Math.max(0, Number(String(it.quantidade_recebida || 0).replace(',', '.')) || 0),
        justificativa: String(it.justificativa || '').trim(),
        ordem: idx
      }))
      .filter(it => it.descricao.length > 0);
  }

  /**
   * Cria uma nova Requisição de Compra com seus itens
   */
  static async criar(dados = {}, itensRaw = []) {
    const itens = this._normalizarItens(itensRaw);
    if (itens.length === 0) {
      throw new Error('Adicione pelo menos um item na requisição de compra.');
    }

    const dataSolic = (dados.data_solicitacao && /^\d{4}-\d{2}-\d{2}$/.test(dados.data_solicitacao))
      ? dados.data_solicitacao
      : getHojeYMD();

    const numeroLimpo = String(dados.numero || '').trim().toUpperCase() || await this.gerarProximoNumero(dataSolic);
    const prioridade = PRIORIDADES_VALIDAS.includes(String(dados.prioridade || '').toUpperCase())
      ? String(dados.prioridade).toUpperCase()
      : 'NORMAL';
    const status = STATUS_VALIDOS.includes(String(dados.status || '').toUpperCase())
      ? String(dados.status).toUpperCase()
      : 'ENVIADA';

    const padrao = await Obra.getPadrao();
    const payloadCab = {
      numero: numeroLimpo,
      data_solicitacao: dataSolic,
      solicitante: String(dados.solicitante || 'Almoxarifado').trim(),
      solicitante_id: dados.solicitante_id ? parseInt(dados.solicitante_id, 10) || null : null,
      setor: String(dados.setor || 'Campo / Obra').trim(),
      centro_custo: String(dados.centro_custo || '').trim(),
      prioridade,
      status,
      numero_pedido_erp: String(dados.numero_pedido_erp || '').trim() || null,
      fornecedor: String(dados.fornecedor || '').trim() || null,
      email_destino: String(dados.email_destino || '').trim() || null,
      observacoes: String(dados.observacoes || '').trim() || null,
      obra_id: dados.obra_id ? parseInt(dados.obra_id, 10) : padrao.obra_id,
      almoxarifado_id: dados.almoxarifado_id ? parseInt(dados.almoxarifado_id, 10) : padrao.almoxarifado_id
    };

    if (isSupabase && supabase) {
      const { data: inserted, error: errCab } = await supabase
        .from('requisicoes_compra')
        .insert([payloadCab])
        .select('*')
        .single();
      if (errCab) {
        if (String(errCab.code) === '23505') {
          throw new Error(`Já existe uma requisição de compra com o número "${numeroLimpo}".`);
        }
        throw errCab;
      }

      const linhasItens = itens.map(it => ({
        ...it,
        requisicao_compra_id: inserted.id
      }));
      const { error: errItens } = await supabase
        .from('requisicoes_compra_itens')
        .insert(linhasItens);
      if (errItens) {
        // Reverte cabeçalho se itens falharem
        await supabase.from('requisicoes_compra').delete().eq('id', inserted.id);
        throw errItens;
      }

      return inserted.id;
    }

    if (!db) throw new Error('Banco de dados indisponível.');

    const insertCab = db.prepare(`
      INSERT INTO requisicoes_compra (
        numero, data_solicitacao, solicitante, solicitante_id, setor, centro_custo,
        prioridade, status, numero_pedido_erp, fornecedor, email_destino, observacoes,
        obra_id, almoxarifado_id
      ) VALUES (
        @numero, @data_solicitacao, @solicitante, @solicitante_id, @setor, @centro_custo,
        @prioridade, @status, @numero_pedido_erp, @fornecedor, @email_destino, @observacoes,
        @obra_id, @almoxarifado_id
      )
    `);
    const insertItem = db.prepare(`
      INSERT INTO requisicoes_compra_itens (
        requisicao_compra_id, produto_id, codigo_item, descricao, unidade,
        quantidade_solicitada, quantidade_estoque, quantidade_recebida, justificativa, ordem
      ) VALUES (
        @requisicao_compra_id, @produto_id, @codigo_item, @descricao, @unidade,
        @quantidade_solicitada, @quantidade_estoque, @quantidade_recebida, @justificativa, @ordem
      )
    `);

    const tx = db.transaction(() => {
      const res = insertCab.run(payloadCab);
      const reqId = res.lastInsertRowid;
      for (const it of itens) {
        insertItem.run({ ...it, requisicao_compra_id: reqId });
      }
      return reqId;
    });

    try {
      return tx();
    } catch (e) {
      if (String(e.message || '').includes('UNIQUE')) {
        throw new Error(`Já existe uma requisição de compra com o número "${numeroLimpo}".`);
      }
      throw e;
    }
  }

  /**
   * Atualiza cabeçalho e (opcionalmente) a lista completa de itens da requisição
   */
  static async atualizar(id, dados = {}, itensRaw = null) {
    const idNum = parseInt(id, 10);
    if (!idNum) throw new Error('ID inválido.');

    const prioridade = PRIORIDADES_VALIDAS.includes(String(dados.prioridade || '').toUpperCase())
      ? String(dados.prioridade).toUpperCase()
      : 'NORMAL';
    const status = STATUS_VALIDOS.includes(String(dados.status || '').toUpperCase())
      ? String(dados.status).toUpperCase()
      : 'ENVIADA';

    const payload = {
      numero: String(dados.numero || '').trim().toUpperCase(),
      data_solicitacao: dados.data_solicitacao || getHojeYMD(),
      solicitante: String(dados.solicitante || '').trim(),
      setor: String(dados.setor || 'Campo / Obra').trim(),
      centro_custo: String(dados.centro_custo || '').trim(),
      prioridade,
      status,
      numero_pedido_erp: String(dados.numero_pedido_erp || '').trim() || null,
      fornecedor: String(dados.fornecedor || '').trim() || null,
      email_destino: String(dados.email_destino || '').trim() || null,
      observacoes: String(dados.observacoes || '').trim() || null,
      atualizado_em: new Date().toISOString()
    };

    const itens = itensRaw !== null ? this._normalizarItens(itensRaw) : null;
    if (itens !== null && itens.length === 0) {
      throw new Error('A requisição de compra precisa ter pelo menos um item.');
    }

    if (isSupabase && supabase) {
      const { error: errUp } = await supabase
        .from('requisicoes_compra')
        .update(payload)
        .eq('id', idNum);
      if (errUp) {
        if (String(errUp.code) === '23505') {
          throw new Error(`Já existe outra requisição com o número "${payload.numero}".`);
        }
        throw errUp;
      }

      if (itens !== null) {
        const { error: errDel } = await supabase
          .from('requisicoes_compra_itens')
          .delete()
          .eq('requisicao_compra_id', idNum);
        if (errDel) throw errDel;

        const linhas = itens.map(it => ({ ...it, requisicao_compra_id: idNum }));
        const { error: errIns } = await supabase
          .from('requisicoes_compra_itens')
          .insert(linhas);
        if (errIns) throw errIns;
      }
      return true;
    }

    if (!db) throw new Error('Banco de dados indisponível.');

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE requisicoes_compra
        SET numero = @numero,
            data_solicitacao = @data_solicitacao,
            solicitante = @solicitante,
            setor = @setor,
            centro_custo = @centro_custo,
            prioridade = @prioridade,
            status = @status,
            numero_pedido_erp = @numero_pedido_erp,
            fornecedor = @fornecedor,
            email_destino = @email_destino,
            observacoes = @observacoes,
            atualizado_em = datetime('now', 'localtime')
        WHERE id = @id
      `).run({ ...payload, id: idNum });

      if (itens !== null) {
        db.prepare('DELETE FROM requisicoes_compra_itens WHERE requisicao_compra_id = ?').run(idNum);
        const ins = db.prepare(`
          INSERT INTO requisicoes_compra_itens (
            requisicao_compra_id, produto_id, codigo_item, descricao, unidade,
            quantidade_solicitada, quantidade_estoque, quantidade_recebida, justificativa, ordem
          ) VALUES (
            @requisicao_compra_id, @produto_id, @codigo_item, @descricao, @unidade,
            @quantidade_solicitada, @quantidade_estoque, @quantidade_recebida, @justificativa, @ordem
          )
        `);
        for (const it of itens) {
          ins.run({ ...it, requisicao_compra_id: idNum });
        }
      }
    });

    tx();
    return true;
  }

  /**
   * Atualização rápida de status / nº do pedido ERP / fornecedor / observações
   */
  static async atualizarStatus(id, dados = {}) {
    const idNum = parseInt(id, 10);
    if (!idNum) throw new Error('ID inválido.');

    const status = STATUS_VALIDOS.includes(String(dados.status || '').toUpperCase())
      ? String(dados.status).toUpperCase()
      : 'ENVIADA';

    const patch = {
      status,
      numero_pedido_erp: dados.numero_pedido_erp !== undefined ? (String(dados.numero_pedido_erp || '').trim() || null) : undefined,
      fornecedor: dados.fornecedor !== undefined ? (String(dados.fornecedor || '').trim() || null) : undefined,
      email_destino: dados.email_destino !== undefined ? (String(dados.email_destino || '').trim() || null) : undefined,
      observacoes: dados.observacoes !== undefined ? (String(dados.observacoes || '').trim() || null) : undefined,
      atualizado_em: new Date().toISOString()
    };
    Object.keys(patch).forEach(k => patch[k] === undefined && delete patch[k]);

    if (isSupabase && supabase) {
      const { error } = await supabase
        .from('requisicoes_compra')
        .update(patch)
        .eq('id', idNum);
      if (error) throw error;
      return true;
    }

    if (!db) throw new Error('Banco de dados indisponível.');
    const sets = Object.keys(patch)
      .filter(k => k !== 'atualizado_em')
      .map(k => `${k} = @${k}`);
    sets.push("atualizado_em = datetime('now', 'localtime')");
    db.prepare(`UPDATE requisicoes_compra SET ${sets.join(', ')} WHERE id = @id`).run({ ...patch, id: idNum });
    return true;
  }

  /**
   * Exclui uma requisição de compra (e seus itens via cascade)
   */
  static async excluir(id) {
    const idNum = parseInt(id, 10);
    if (!idNum) throw new Error('ID inválido.');

    if (isSupabase && supabase) {
      const { error } = await supabase.from('requisicoes_compra').delete().eq('id', idNum);
      if (error) throw error;
      return true;
    }

    if (!db) throw new Error('Banco de dados indisponível.');
    db.prepare('DELETE FROM requisicoes_compra WHERE id = ?').run(idNum);
    return true;
  }
}

module.exports = RequisicaoCompra;
