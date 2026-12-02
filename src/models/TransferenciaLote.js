const db = require('../../config/database');
const { supabase } = require('../../config/supabase');
const isSupabase = process.env.DB_DRIVER === 'supabase' || !!process.env.VERCEL || !db;
const Obra = require('./Obra');
const Produto = require('./Produto');
const Movimentacao = require('./Movimentacao');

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

const STATUS_VALIDOS = ['RASCUNHO', 'EM_TRANSITO', 'RECEBIDO', 'RECEBIDO_COM_DIVERGENCIA', 'CANCELADO'];
const CONDICOES_VALIDAS = ['NOVO', 'BOM', 'USADO', 'MANUTENCAO', 'AVARIADO'];

class TransferenciaLote {
  static getHojeYMD() {
    return getHojeYMD();
  }

  /**
   * Gera número padrão do Romaneio / Guia (ex: TRF-2026-1202, TRF-2026-1202-02)
   */
  static async gerarProximoNumero(dataEnvio = null) {
    const ymd = (dataEnvio && /^\d{4}-\d{2}-\d{2}$/.test(dataEnvio)) ? dataEnvio : getHojeYMD();
    const [ano, mes, dia] = ymd.split('-');
    const base = `TRF-${ano}-${mes}${dia}`;

    let existentes = [];
    try {
      if (isSupabase && supabase) {
        const { data, error } = await supabase
          .from('transferencias_lote')
          .select('numero')
          .ilike('numero', `${base}%`);
        if (!error && Array.isArray(data)) {
          existentes = data.map(r => String(r.numero || '').toUpperCase());
        }
      } else if (db) {
        const rows = db.prepare('SELECT numero FROM transferencias_lote WHERE numero LIKE ?').all(`${base}%`);
        existentes = rows.map(r => String(r.numero || '').toUpperCase());
      }
    } catch (_) {
      return base;
    }

    if (!existentes.includes(base.toUpperCase())) return base;
    let seq = 2;
    while (seq < 100) {
      const cand = `${base}-${String(seq).padStart(2, '0')}`;
      if (!existentes.includes(cand.toUpperCase())) return cand;
      seq++;
    }
    return `${base}-${Date.now().toString().slice(-4)}`;
  }

  static formatarLabelLocal(obraNome, almoxNome, totalAlmoxNaObra = 1) {
    const ob = String(obraNome || '').trim();
    const al = String(almoxNome || '').trim();
    if (!al) return ob || 'Almoxarifado';
    if (totalAlmoxNaObra <= 1) return ob || al;
    if (al.toLowerCase() === 'almoxarifado central' && ob) return ob;
    return ob ? `${ob} › ${al}` : al;
  }

  static async _mapearObrasEAlmox() {
    const obras = await Obra.listarComAlmoxarifados({ incluirInativas: true });
    const obraMap = new Map();
    const almoxMap = new Map();
    (obras || []).forEach(o => {
      obraMap.set(String(o.id), o);
      const alms = o.almoxarifados || [];
      alms.forEach(a => {
        almoxMap.set(String(a.id), {
          ...a,
          obra_nome: o.nome,
          obra_id: o.id,
          label_limpo: this.formatarLabelLocal(o.nome, a.nome, alms.length)
        });
      });
    });
    return { obras: obras || [], obraMap, almoxMap };
  }

  static _normalizarItens(itensRaw = []) {
    return (Array.isArray(itensRaw) ? itensRaw : [])
      .map((it, idx) => {
        const cond = String(it.condicao || 'BOM').trim().toUpperCase();
        return {
          produto_id: it.produto_id ? parseInt(it.produto_id, 10) || null : null,
          codigo_item: String(it.codigo_item || '').trim().toUpperCase(),
          descricao: String(it.descricao || '').trim(),
          unidade: String(it.unidade || 'UN').trim().toUpperCase() || 'UN',
          tag_patrimonio: String(it.tag_patrimonio || '').trim(),
          condicao: CONDICOES_VALIDAS.includes(cond) ? cond : 'BOM',
          quantidade: Math.max(1, parseInt(it.quantidade, 10) || Number(String(it.quantidade || 1).replace(',', '.')) || 1),
          saldo_origem_antes: Math.max(0, Number(String(it.saldo_origem_antes || 0).replace(',', '.')) || 0),
          observacao: String(it.observacao || '').trim(),
          ordem: idx
        };
      })
      .filter(it => it.descricao.length > 0);
  }

  /**
   * Lista transferências / romaneios visíveis no escopo ativo (origem OU destino na obra/almoxarifado)
   */
  static async listar(filtros = {}, escopo = {}) {
    const { obraMap, almoxMap } = await this._mapearObrasEAlmox();
    let headers = [];
    let allItens = [];

    if (isSupabase && supabase) {
      const { data: reqData, error: reqErr } = await supabase
        .from('transferencias_lote')
        .select('*')
        .order('data_envio', { ascending: false })
        .order('id', { ascending: false });

      if (reqErr) {
        if (isTabelaAusenteError(reqErr)) {
          return { tabelaAusente: true, transferencias: [] };
        }
        throw reqErr;
      }
      headers = reqData || [];

      if (headers.length > 0) {
        const ids = headers.map(h => h.id);
        const { data: itensData, error: itensErr } = await supabase
          .from('transferencias_lote_itens')
          .select('*')
          .in('transferencia_id', ids)
          .order('ordem', { ascending: true })
          .order('id', { ascending: true });
        if (itensErr && !isTabelaAusenteError(itensErr)) throw itensErr;
        allItens = itensData || [];
      }
    } else if (db) {
      headers = db.prepare('SELECT * FROM transferencias_lote ORDER BY data_envio DESC, id DESC').all();
      if (headers.length > 0) {
        allItens = db.prepare(`
          SELECT * FROM transferencias_lote_itens
          ORDER BY transferencia_id ASC, ordem ASC, id ASC
        `).all();
      }
    }

    // Filtra pelo escopo ativo (mostra envios saindo OU chegando na obra/almoxarifado ativo)
    if (escopo && escopo.almoxarifado_id) {
      const aid = String(escopo.almoxarifado_id);
      headers = headers.filter(h =>
        String(h.almoxarifado_origem_id || '') === aid ||
        String(h.almoxarifado_destino_id || '') === aid
      );
    } else if (escopo && escopo.obra_id) {
      const oid = String(escopo.obra_id);
      headers = headers.filter(h =>
        String(h.obra_origem_id || '') === oid ||
        String(h.obra_destino_id || '') === oid
      );
    }

    const itensPorTrf = new Map();
    for (const it of allItens) {
      const tid = String(it.transferencia_id);
      if (!itensPorTrf.has(tid)) itensPorTrf.set(tid, []);
      itensPorTrf.get(tid).push({
        ...it,
        quantidade: Number(it.quantidade || 0),
        saldo_origem_antes: Number(it.saldo_origem_antes || 0),
        quantidade_recebida: (it.quantidade_recebida !== null && it.quantidade_recebida !== undefined) ? Number(it.quantidade_recebida) : null
      });
    }

    let lista = headers.map(h => {
      const itens = itensPorTrf.get(String(h.id)) || [];
      const almOrigem = h.almoxarifado_origem_id ? almoxMap.get(String(h.almoxarifado_origem_id)) : null;
      const obraOrigem = h.obra_origem_id ? obraMap.get(String(h.obra_origem_id)) : null;
      const almDest = h.almoxarifado_destino_id ? almoxMap.get(String(h.almoxarifado_destino_id)) : null;
      const origemLabel = almOrigem ? almOrigem.label_limpo : (h.origem_nome || (obraOrigem ? obraOrigem.nome : 'Almoxarifado'));
      const destinoLabel = almDest ? almDest.label_limpo : (h.destino_nome || '-');

      return {
        ...h,
        destino_nome: destinoLabel,
        estoque_movimentado: Boolean(h.estoque_movimentado),
        estoque_destino_movimentado: Boolean(h.estoque_destino_movimentado),
        origem_exibicao: origemLabel,
        itens,
        total_itens: itens.length,
        total_unidades: itens.reduce((acc, it) => acc + Number(it.quantidade || 0), 0),
        total_unidades_recebidas: itens.reduce((acc, it) => acc + (it.quantidade_recebida !== null ? Number(it.quantidade_recebida) : 0), 0)
      };
    });

    if (filtros.status && filtros.status !== 'TODOS') {
      lista = lista.filter(t => t.status === filtros.status);
    }
    if (filtros.tipo_destino && filtros.tipo_destino !== 'TODOS') {
      lista = lista.filter(t => t.tipo_destino === filtros.tipo_destino);
    }
    if (filtros.busca && String(filtros.busca).trim()) {
      const q = normTexto(filtros.busca);
      lista = lista.filter(t => {
        const cab = normTexto([
          t.numero,
          t.origem_exibicao,
          t.destino_nome,
          t.responsavel_envio,
          t.responsavel_recebimento,
          t.motorista,
          t.veiculo_placa,
          t.nota_fiscal,
          t.observacoes
        ].join(' '));
        if (cab.includes(q)) return true;
        return t.itens.some(it =>
          normTexto(`${it.codigo_item || ''} ${it.descricao || ''} ${it.tag_patrimonio || ''} ${it.observacao || ''}`).includes(q)
        );
      });
    }

    return { tabelaAusente: false, transferencias: lista };
  }

  /**
   * Busca um romaneio/transferência completo por ID
   */
  static async findById(id) {
    const idNum = parseInt(id, 10);
    if (!idNum) return null;

    const { obraMap, almoxMap } = await this._mapearObrasEAlmox();
    let header = null;
    let itens = [];

    if (isSupabase && supabase) {
      const { data, error } = await supabase
        .from('transferencias_lote')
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
        .from('transferencias_lote_itens')
        .select('*')
        .eq('transferencia_id', idNum)
        .order('ordem', { ascending: true })
        .order('id', { ascending: true });
      if (itensErr) throw itensErr;
      itens = itensData || [];
    } else if (db) {
      header = db.prepare('SELECT * FROM transferencias_lote WHERE id = ?').get(idNum);
      if (!header) return null;
      itens = db.prepare(`
        SELECT * FROM transferencias_lote_itens
        WHERE transferencia_id = ?
        ORDER BY ordem ASC, id ASC
      `).all(idNum);
    }

    const itensNorm = (itens || []).map(it => ({
      ...it,
      quantidade: Number(it.quantidade || 0),
      saldo_origem_antes: Number(it.saldo_origem_antes || 0),
      quantidade_recebida: (it.quantidade_recebida !== null && it.quantidade_recebida !== undefined) ? Number(it.quantidade_recebida) : null
    }));

    const almOrigem = header.almoxarifado_origem_id ? almoxMap.get(String(header.almoxarifado_origem_id)) : null;
    const obraOrigem = header.obra_origem_id ? obraMap.get(String(header.obra_origem_id)) : null;
    const almDest = header.almoxarifado_destino_id ? almoxMap.get(String(header.almoxarifado_destino_id)) : null;

    return {
      ...header,
      destino_nome: almDest ? almDest.label_limpo : (header.destino_nome || '-'),
      estoque_movimentado: Boolean(header.estoque_movimentado),
      estoque_destino_movimentado: Boolean(header.estoque_destino_movimentado),
      origem_exibicao: almOrigem ? almOrigem.label_limpo : (header.origem_nome || (obraOrigem ? obraOrigem.nome : 'Almoxarifado')),
      itens: itensNorm,
      total_itens: itensNorm.length,
      total_unidades: itensNorm.reduce((acc, it) => acc + it.quantidade, 0),
      total_unidades_recebidas: itensNorm.reduce((acc, it) => acc + (it.quantidade_recebida !== null ? it.quantidade_recebida : 0), 0)
    };
  }

  /**
   * Cria um novo Romaneio / Transferência em Lote e opcionalmente já movimenta o estoque
   */
  static async criar(dados = {}, itensRaw = [], options = {}) {
    const itens = this._normalizarItens(itensRaw);
    if (itens.length === 0) {
      throw new Error('Adicione pelo menos um item para criar o romaneio de envio.');
    }

    const { almoxMap, obraMap } = await this._mapearObrasEAlmox();
    const padrao = await Obra.getPadrao();

    const dataEnvio = (dados.data_envio && /^\d{4}-\d{2}-\d{2}$/.test(dados.data_envio)) ? dados.data_envio : getHojeYMD();
    const numeroLimpo = String(dados.numero || '').trim().toUpperCase() || await this.gerarProximoNumero(dataEnvio);
    const tipoDestino = String(dados.tipo_destino || 'INTERNO').toUpperCase() === 'EXTERNO' ? 'EXTERNO' : 'INTERNO';

    const almoxOrigemId = dados.almoxarifado_origem_id ? parseInt(dados.almoxarifado_origem_id, 10) : padrao.almoxarifado_id;
    const almOrigemObj = almoxOrigemId ? almoxMap.get(String(almoxOrigemId)) : null;
    const obraOrigemId = almOrigemObj
      ? almOrigemObj.obra_id
      : (dados.obra_origem_id ? parseInt(dados.obra_origem_id, 10) : padrao.obra_id);
    const obraOrigemObj = obraOrigemId ? obraMap.get(String(obraOrigemId)) : null;
    const origemNome = almOrigemObj
      ? almOrigemObj.label_limpo
      : (String(dados.origem_nome || '').trim() || (obraOrigemObj ? obraOrigemObj.nome : 'Almoxarifado'));

    let obraDestinoId = null;
    let almoxDestinoId = null;
    let destinoNome = String(dados.destino_nome || '').trim();

    if (tipoDestino === 'INTERNO') {
      almoxDestinoId = dados.almoxarifado_destino_id ? parseInt(dados.almoxarifado_destino_id, 10) : null;
      if (!almoxDestinoId) {
        throw new Error('Selecione o canteiro / almoxarifado de destino.');
      }
      if (String(almoxDestinoId) === String(almoxOrigemId)) {
        throw new Error('O almoxarifado de destino precisa ser diferente do almoxarifado de origem.');
      }
      const almDestObj = almoxMap.get(String(almoxDestinoId));
      if (!almDestObj) {
        throw new Error('Almoxarifado de destino não encontrado.');
      }
      obraDestinoId = almDestObj.obra_id;
      destinoNome = almDestObj.label_limpo;
    } else {
      if (!destinoNome) {
        throw new Error('Informe o nome do destino.');
      }
    }

    const efetivarAgora = Boolean(options.efetivarEstoque);
    const statusInicial = efetivarAgora
      ? 'EM_TRANSITO'
      : (STATUS_VALIDOS.includes(String(dados.status || '').toUpperCase()) ? String(dados.status).toUpperCase() : 'RASCUNHO');

    // Valida saldos ANTES de gravar se for movimentar o estoque agora
    if (efetivarAgora) {
      await this._validarSaldosItens(itens, tipoDestino === 'INTERNO' ? almoxDestinoId : null);
    }

    const payloadCab = {
      numero: numeroLimpo,
      data_envio: dataEnvio,
      tipo_destino: tipoDestino,
      obra_origem_id: obraOrigemId,
      almoxarifado_origem_id: almoxOrigemId,
      origem_nome: origemNome,
      obra_destino_id: obraDestinoId,
      almoxarifado_destino_id: almoxDestinoId,
      destino_nome: destinoNome,
      responsavel_envio: String(dados.responsavel_envio || 'Almoxarifado').trim(),
      responsavel_recebimento: String(dados.responsavel_recebimento || '').trim() || null,
      motorista: String(dados.motorista || '').trim() || null,
      veiculo_placa: String(dados.veiculo_placa || '').trim().toUpperCase() || null,
      nota_fiscal: String(dados.nota_fiscal || '').trim() || null,
      status: statusInicial,
      estoque_movimentado: isSupabase ? false : 0,
      observacoes: String(dados.observacoes || '').trim() || null
    };

    let createdId = null;

    if (isSupabase && supabase) {
      const { data: insCab, error: errCab } = await supabase
        .from('transferencias_lote')
        .insert([payloadCab])
        .select('*')
        .single();
      if (errCab) {
        if (String(errCab.code) === '23505') {
          throw new Error(`Já existe um romaneio/transferência com o número "${numeroLimpo}".`);
        }
        throw errCab;
      }
      createdId = insCab.id;

      const linhas = itens.map(it => ({ ...it, transferencia_id: createdId }));
      const { error: errIt } = await supabase.from('transferencias_lote_itens').insert(linhas);
      if (errIt) {
        await supabase.from('transferencias_lote').delete().eq('id', createdId);
        throw errIt;
      }
    } else if (db) {
      const insCab = db.prepare(`
        INSERT INTO transferencias_lote (
          numero, data_envio, tipo_destino, obra_origem_id, almoxarifado_origem_id, origem_nome,
          obra_destino_id, almoxarifado_destino_id, destino_nome, responsavel_envio,
          responsavel_recebimento, motorista, veiculo_placa, nota_fiscal, status,
          estoque_movimentado, observacoes
        ) VALUES (
          @numero, @data_envio, @tipo_destino, @obra_origem_id, @almoxarifado_origem_id, @origem_nome,
          @obra_destino_id, @almoxarifado_destino_id, @destino_nome, @responsavel_envio,
          @responsavel_recebimento, @motorista, @veiculo_placa, @nota_fiscal, @status,
          @estoque_movimentado, @observacoes
        )
      `);
      const insIt = db.prepare(`
        INSERT INTO transferencias_lote_itens (
          transferencia_id, produto_id, codigo_item, descricao, unidade, tag_patrimonio,
          condicao, quantidade, saldo_origem_antes, observacao, ordem
        ) VALUES (
          @transferencia_id, @produto_id, @codigo_item, @descricao, @unidade, @tag_patrimonio,
          @condicao, @quantidade, @saldo_origem_antes, @observacao, @ordem
        )
      `);

      const tx = db.transaction(() => {
        const res = insCab.run(payloadCab);
        const tid = res.lastInsertRowid;
        for (const it of itens) insIt.run({ ...it, transferencia_id: tid });
        return tid;
      });
      try {
        createdId = tx();
      } catch (e) {
        if (String(e.message || '').includes('UNIQUE')) {
          throw new Error(`Já existe um romaneio/transferência com o número "${numeroLimpo}".`);
        }
        throw e;
      }
    } else {
      throw new Error('Banco de dados indisponível.');
    }

    if (efetivarAgora) {
      await this.efetivarMovimentacaoEstoque(createdId, payloadCab.responsavel_envio);
    }

    return createdId;
  }

  /**
   * Valida se todos os itens vinculados ao inventário possuem saldo suficiente na origem
   */
  static async _validarSaldosItens(itens, almoxDestinoId = null) {
    const somaPorProd = new Map();
    for (const it of itens) {
      if (!it.produto_id) continue;
      const pid = String(it.produto_id);
      somaPorProd.set(pid, (somaPorProd.get(pid) || 0) + Number(it.quantidade || 0));
    }

    for (const [pid, qtdTotal] of somaPorProd.entries()) {
      const prod = await Produto.findById(parseInt(pid, 10));
      if (!prod) {
        throw new Error(`Produto #${pid} não encontrado no inventário.`);
      }
      if (almoxDestinoId && String(prod.almoxarifado_id) === String(almoxDestinoId)) {
        throw new Error(`O item "${prod.nome}" já está no almoxarifado de destino selecionado.`);
      }
      if (Number(prod.quantidade || 0) < qtdTotal) {
        throw new Error(
          `Saldo insuficiente para "${prod.nome}": disponível ${prod.quantidade} ${prod.unidade_medida || 'UN'}, solicitado ${qtdTotal}.`
        );
      }
    }
  }

  /**
   * Etapa 1 (Despacho na Origem): Dá SAÍDA no estoque de origem e coloca o romaneio EM TRÂNSITO.
   * Os itens SÓ entram no estoque de destino após a conferência/aceite no almoxarifado de destino!
   */
  static async efetivarMovimentacaoEstoque(id, responsavelNome = 'Almoxarifado') {
    const trf = await this.findById(id);
    if (!trf) throw new Error('Romaneio de transferência não encontrado.');
    if (trf.estoque_movimentado) {
      return { jaMovimentado: true, itensMovimentados: 0 };
    }
    if (trf.status === 'CANCELADO') {
      throw new Error('Não é possível despachar um romaneio cancelado.');
    }

    const itensVinculados = (trf.itens || []).filter(it => it.produto_id);
    await this._validarSaldosItens(
      itensVinculados,
      trf.tipo_destino === 'INTERNO' ? trf.almoxarifado_destino_id : null
    );

    const padrao = await Obra.getPadrao();
    let movimentados = 0;
    for (const it of itensVinculados) {
      const qtd = Math.max(1, parseInt(it.quantidade, 10) || Math.round(Number(it.quantidade || 1)));
      const prodOrigem = await Produto.findById(it.produto_id);
      if (!prodOrigem) continue;

      const motivoBase = `Romaneio ${trf.numero} — Envio p/ ${trf.destino_nome} (Aguardando conferência no destino)${it.observacao ? ' • ' + it.observacao : ''}`;

      await Movimentacao.registrar({
        produto_id: prodOrigem.id,
        tipo: 'SAIDA',
        quantidade: qtd,
        colaborador: `Envio p/ ${trf.destino_nome}`,
        responsavel: responsavelNome || trf.responsavel_envio || 'Almoxarifado',
        motivo: motivoBase,
        documento_ref: trf.numero,
        obra_id: Number(prodOrigem.obra_id || trf.obra_origem_id || padrao.obra_id),
        almoxarifado_id: Number(prodOrigem.almoxarifado_id || trf.almoxarifado_origem_id || padrao.almoxarifado_id)
      });
      movimentados++;
    }

    const novoStatus = 'EM_TRANSITO';
    if (isSupabase && supabase) {
      const { error } = await supabase
        .from('transferencias_lote')
        .update({
          estoque_movimentado: true,
          status: novoStatus,
          atualizado_em: new Date().toISOString()
        })
        .eq('id', trf.id);
      if (error) throw error;
    } else if (db) {
      db.prepare(`
        UPDATE transferencias_lote
        SET estoque_movimentado = 1, status = ?, atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(novoStatus, trf.id);
    }

    return { jaMovimentado: false, itensMovimentados: movimentados };
  }

  /**
   * Verifica se o contexto (obra/almoxarifado selecionado no topo) corresponde ao destino do romaneio
   */
  static isContextoNoDestino(trf, escopo = {}) {
    if (!trf || !trf.almoxarifado_destino_id || !escopo) return false;
    if (escopo.almoxarifado_id) {
      return String(escopo.almoxarifado_id) === String(trf.almoxarifado_destino_id);
    }
    if (escopo.obra_id && trf.obra_destino_id) {
      return String(escopo.obra_id) === String(trf.obra_destino_id);
    }
    return false;
  }

  /**
   * Etapa 2 (Conferência e Aceite no Destino):
   * Exige que o almoxarifado de destino esteja selecionado. Confere cada item (aceitando ou
   * registrando divergência/observação) e dá ENTRADA real no estoque do destino com as quantidades conferidas.
   */
  static async confirmarRecebimento(id, { conferido_por, observacao_recebimento, itensConferidos = [], escopo = {} }) {
    const trf = await this.findById(id);
    if (!trf) throw new Error('Romaneio de transferência não encontrado.');
    if (!trf.estoque_movimentado) {
      throw new Error('Este romaneio ainda é um rascunho. Ele precisa ser despachado na origem antes de ser recebido.');
    }
    if (trf.estoque_destino_movimentado) {
      throw new Error('O recebimento deste romaneio já foi confirmado e os itens já entraram no estoque.');
    }
    if (trf.status === 'CANCELADO') {
      throw new Error('Não é possível receber um romaneio cancelado.');
    }
    if (!trf.almoxarifado_destino_id) {
      throw new Error('Este romaneio não possui um almoxarifado de destino vinculado.');
    }

    if (!this.isContextoNoDestino(trf, escopo)) {
      throw new Error(
        `Para conferir e dar entrada no estoque, selecione o almoxarifado de destino "${trf.destino_nome}" no seletor do topo da tela.`
      );
    }

    const almoxDestino = await Obra.findAlmoxarifadoById(trf.almoxarifado_destino_id);
    if (!almoxDestino) throw new Error('Almoxarifado de destino não encontrado.');

    const mapConferidos = new Map();
    (Array.isArray(itensConferidos) ? itensConferidos : []).forEach(c => {
      if (c && c.item_id !== undefined && c.item_id !== null) {
        mapConferidos.set(String(c.item_id), {
          quantidade_recebida: Math.max(0, parseInt(c.quantidade_recebida, 10) || 0),
          observacao_recebimento: String(c.observacao_recebimento || '').trim()
        });
      }
    });

    const prodsDestino = await Produto.findAll({ almoxarifado_id: almoxDestino.id });
    const conferidoPorFinal = String(conferido_por || 'Responsável Destino').trim();
    const obsGeralRec = String(observacao_recebimento || '').trim() || null;

    let houveDivergencia = false;
    let totalItensEntraram = 0;
    let totalUnidadesEntraram = 0;

    for (const it of (trf.itens || [])) {
      const conf = mapConferidos.get(String(it.id));
      const qtdEnviada = Math.max(0, Math.round(Number(it.quantidade || 0)));
      const qtdRecebida = conf ? conf.quantidade_recebida : qtdEnviada;
      const obsItem = conf ? conf.observacao_recebimento : '';

      if (qtdRecebida !== qtdEnviada || obsItem.length > 0) {
        houveDivergencia = true;
      }

      // Persiste a conferência do item
      if (isSupabase && supabase) {
        const { error: errUpIt } = await supabase
          .from('transferencias_lote_itens')
          .update({
            quantidade_recebida: qtdRecebida,
            observacao_recebimento: obsItem || null
          })
          .eq('id', it.id);
        if (errUpIt) throw errUpIt;
      } else if (db) {
        db.prepare(`
          UPDATE transferencias_lote_itens
          SET quantidade_recebida = ?, observacao_recebimento = ?
          WHERE id = ?
        `).run(qtdRecebida, obsItem || null, it.id);
      }

      // Dá entrada no estoque do almoxarifado de destino com a quantidade efetivamente recebida
      if (qtdRecebida > 0) {
        const prodOrigem = it.produto_id ? await Produto.findById(it.produto_id) : null;
        const skuBusca = (prodOrigem && prodOrigem.sku) ? prodOrigem.sku : it.codigo_item;
        const nomeBusca = (prodOrigem && prodOrigem.nome) ? prodOrigem.nome : it.descricao;

        let prodDestino = prodsDestino.find(p =>
          (skuBusca && p.sku && p.sku.trim().toUpperCase() === skuBusca.trim().toUpperCase()) ||
          (nomeBusca && p.nome && p.nome.trim().toLowerCase() === nomeBusca.trim().toLowerCase())
        );

        if (!prodDestino) {
          const novoId = await Produto.create({
            sku: skuBusca || Produto.gerarSku(prodOrigem ? prodOrigem.categoria : 'Outros'),
            nome: nomeBusca,
            categoria: prodOrigem ? prodOrigem.categoria : 'Outros',
            marca: prodOrigem ? prodOrigem.marca : null,
            unidade_medida: (prodOrigem && prodOrigem.unidade_medida) || it.unidade || 'UN',
            quantidade: 0,
            estoque_minimo: prodOrigem ? (prodOrigem.estoque_minimo || 0) : 0,
            preco_unitario: prodOrigem ? (prodOrigem.preco_unitario || 0) : 0,
            localizacao: prodOrigem ? prodOrigem.localizacao : null,
            tamanho: prodOrigem ? prodOrigem.tamanho : null,
            cor: prodOrigem ? prodOrigem.cor : null,
            peso: prodOrigem ? prodOrigem.peso : null,
            numero_serie: prodOrigem ? prodOrigem.numero_serie : null,
            ca: prodOrigem ? prodOrigem.ca : null,
            patrimonio: (prodOrigem && prodOrigem.patrimonio) || null,
            tag: (prodOrigem && prodOrigem.tag) || it.tag_patrimonio || null,
            observacao: prodOrigem ? prodOrigem.observacao : (it.observacao || null),
            condicao: (prodOrigem && prodOrigem.condicao) || it.condicao || 'BOM',
            obra_id: Number(almoxDestino.obra_id),
            almoxarifado_id: Number(almoxDestino.id)
          });
          prodDestino = await Produto.findById(novoId);
          if (prodDestino) prodsDestino.push(prodDestino);
        }

        const notaDiv = qtdRecebida !== qtdEnviada
          ? ` [Divergência: enviado ${qtdEnviada}, recebido ${qtdRecebida}${obsItem ? ' — ' + obsItem : ''}]`
          : (obsItem ? ` [${obsItem}]` : '');

        await Movimentacao.registrar({
          produto_id: prodDestino.id,
          tipo: 'ENTRADA',
          quantidade: qtdRecebida,
          colaborador: `Recebido de ${trf.origem_exibicao}`,
          responsavel: conferidoPorFinal,
          motivo: `Recebimento conferido Romaneio ${trf.numero} de ${trf.origem_exibicao}${notaDiv}`,
          documento_ref: trf.numero,
          obra_id: Number(almoxDestino.obra_id),
          almoxarifado_id: Number(almoxDestino.id)
        });

        totalItensEntraram++;
        totalUnidadesEntraram += qtdRecebida;
      }
    }

    const statusFinal = houveDivergencia ? 'RECEBIDO_COM_DIVERGENCIA' : 'RECEBIDO';
    const agoraIso = new Date().toISOString();

    if (isSupabase && supabase) {
      const { error } = await supabase
        .from('transferencias_lote')
        .update({
          status: statusFinal,
          estoque_destino_movimentado: true,
          conferido_por: conferidoPorFinal,
          responsavel_recebimento: conferidoPorFinal,
          observacao_recebimento: obsGeralRec,
          data_recebimento: agoraIso,
          atualizado_em: agoraIso
        })
        .eq('id', trf.id);
      if (error) throw error;
    } else if (db) {
      db.prepare(`
        UPDATE transferencias_lote
        SET status = ?,
            estoque_destino_movimentado = 1,
            conferido_por = ?,
            responsavel_recebimento = ?,
            observacao_recebimento = ?,
            data_recebimento = datetime('now', 'localtime'),
            atualizado_em = datetime('now', 'localtime')
        WHERE id = ?
      `).run(statusFinal, conferidoPorFinal, conferidoPorFinal, obsGeralRec, trf.id);
    }

    return {
      status: statusFinal,
      houveDivergencia,
      totalItensEntraram,
      totalUnidadesEntraram
    };
  }

  /**
   * Atualiza cabeçalho e (se ainda não movimentou estoque) a lista de itens
   */
  static async atualizar(id, dados = {}, itensRaw = null) {
    const atual = await this.findById(id);
    if (!atual) throw new Error('Romaneio não encontrado.');

    const { almoxMap } = await this._mapearObrasEAlmox();
    const tipoDestino = String(dados.tipo_destino || atual.tipo_destino || 'INTERNO').toUpperCase() === 'EXTERNO' ? 'EXTERNO' : 'INTERNO';

    let obraOrigemId = atual.obra_origem_id;
    let almoxOrigemId = atual.almoxarifado_origem_id;
    let origemNome = atual.origem_nome;
    let obraDestinoId = atual.obra_destino_id;
    let almoxDestinoId = atual.almoxarifado_destino_id;
    let destinoNome = String(dados.destino_nome || atual.destino_nome || '').trim();

    if (!atual.estoque_movimentado) {
      if (dados.almoxarifado_origem_id) {
        const novoOrigId = parseInt(dados.almoxarifado_origem_id, 10);
        const almOrigObj = almoxMap.get(String(novoOrigId));
        if (almOrigObj) {
          almoxOrigemId = novoOrigId;
          obraOrigemId = almOrigObj.obra_id;
          origemNome = almOrigObj.label_limpo;
        }
      }
      if (tipoDestino === 'INTERNO') {
        almoxDestinoId = dados.almoxarifado_destino_id ? parseInt(dados.almoxarifado_destino_id, 10) : null;
        const almDestObj = almoxDestinoId ? almoxMap.get(String(almoxDestinoId)) : null;
        if (!almDestObj) throw new Error('Selecione um almoxarifado de destino válido.');
        if (String(almoxDestinoId) === String(almoxOrigemId)) {
          throw new Error('O almoxarifado de destino precisa ser diferente do almoxarifado de origem.');
        }
        obraDestinoId = almDestObj.obra_id;
        destinoNome = almDestObj.label_limpo;
      } else {
        obraDestinoId = null;
        almoxDestinoId = null;
        if (!destinoNome) throw new Error('Informe o nome do destino.');
      }
    }

    const status = STATUS_VALIDOS.includes(String(dados.status || '').toUpperCase())
      ? String(dados.status).toUpperCase()
      : atual.status;

    const patch = {
      numero: String(dados.numero || atual.numero).trim().toUpperCase(),
      data_envio: dados.data_envio || atual.data_envio,
      tipo_destino: atual.estoque_movimentado ? atual.tipo_destino : tipoDestino,
      obra_origem_id: obraOrigemId,
      almoxarifado_origem_id: almoxOrigemId,
      origem_nome: origemNome,
      obra_destino_id: obraDestinoId,
      almoxarifado_destino_id: almoxDestinoId,
      destino_nome: destinoNome,
      responsavel_envio: String(dados.responsavel_envio || atual.responsavel_envio).trim(),
      responsavel_recebimento: String(dados.responsavel_recebimento || '').trim() || null,
      motorista: String(dados.motorista || '').trim() || null,
      veiculo_placa: String(dados.veiculo_placa || '').trim().toUpperCase() || null,
      nota_fiscal: String(dados.nota_fiscal || '').trim() || null,
      status,
      observacoes: String(dados.observacoes || '').trim() || null,
      data_recebimento: status === 'RECEBIDO' ? (atual.data_recebimento || new Date().toISOString()) : atual.data_recebimento,
      atualizado_em: new Date().toISOString()
    };

    const podeEditarItens = !atual.estoque_movimentado && itensRaw !== null;
    const itens = podeEditarItens ? this._normalizarItens(itensRaw) : null;
    if (podeEditarItens && itens.length === 0) {
      throw new Error('O romaneio precisa ter pelo menos um item.');
    }

    if (isSupabase && supabase) {
      const { error: errUp } = await supabase
        .from('transferencias_lote')
        .update(patch)
        .eq('id', atual.id);
      if (errUp) throw errUp;

      if (podeEditarItens) {
        const { error: errDel } = await supabase
          .from('transferencias_lote_itens')
          .delete()
          .eq('transferencia_id', atual.id);
        if (errDel) throw errDel;

        const linhas = itens.map(it => ({ ...it, transferencia_id: atual.id }));
        const { error: errIns } = await supabase
          .from('transferencias_lote_itens')
          .insert(linhas);
        if (errIns) throw errIns;
      }
      return true;
    }

    if (!db) throw new Error('Banco de dados indisponível.');

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE transferencias_lote
        SET numero = @numero,
            data_envio = @data_envio,
            tipo_destino = @tipo_destino,
            obra_origem_id = @obra_origem_id,
            almoxarifado_origem_id = @almoxarifado_origem_id,
            origem_nome = @origem_nome,
            obra_destino_id = @obra_destino_id,
            almoxarifado_destino_id = @almoxarifado_destino_id,
            destino_nome = @destino_nome,
            responsavel_envio = @responsavel_envio,
            responsavel_recebimento = @responsavel_recebimento,
            motorista = @motorista,
            veiculo_placa = @veiculo_placa,
            nota_fiscal = @nota_fiscal,
            status = @status,
            observacoes = @observacoes,
            data_recebimento = @data_recebimento,
            atualizado_em = datetime('now', 'localtime')
        WHERE id = @id
      `).run({ ...patch, id: atual.id });

      if (podeEditarItens) {
        db.prepare('DELETE FROM transferencias_lote_itens WHERE transferencia_id = ?').run(atual.id);
        const ins = db.prepare(`
          INSERT INTO transferencias_lote_itens (
            transferencia_id, produto_id, codigo_item, descricao, unidade, tag_patrimonio,
            condicao, quantidade, saldo_origem_antes, observacao, ordem
          ) VALUES (
            @transferencia_id, @produto_id, @codigo_item, @descricao, @unidade, @tag_patrimonio,
            @condicao, @quantidade, @saldo_origem_antes, @observacao, @ordem
          )
        `);
        for (const it of itens) ins.run({ ...it, transferencia_id: atual.id });
      }
    });
    tx();
    return true;
  }

  /**
   * Atualiza rapidamente status, recebedor, motorista, placa, NF e observações
   */
  static async atualizarStatus(id, dados = {}) {
    const atual = await this.findById(id);
    if (!atual) throw new Error('Romaneio não encontrado.');

    const status = STATUS_VALIDOS.includes(String(dados.status || '').toUpperCase())
      ? String(dados.status).toUpperCase()
      : atual.status;

    const patch = {
      status,
      responsavel_recebimento: dados.responsavel_recebimento !== undefined ? (String(dados.responsavel_recebimento || '').trim() || null) : atual.responsavel_recebimento,
      motorista: dados.motorista !== undefined ? (String(dados.motorista || '').trim() || null) : atual.motorista,
      veiculo_placa: dados.veiculo_placa !== undefined ? (String(dados.veiculo_placa || '').trim().toUpperCase() || null) : atual.veiculo_placa,
      nota_fiscal: dados.nota_fiscal !== undefined ? (String(dados.nota_fiscal || '').trim() || null) : atual.nota_fiscal,
      observacoes: dados.observacoes !== undefined ? (String(dados.observacoes || '').trim() || null) : atual.observacoes,
      data_recebimento: status === 'RECEBIDO' ? (atual.data_recebimento || new Date().toISOString()) : atual.data_recebimento,
      atualizado_em: new Date().toISOString()
    };

    if (isSupabase && supabase) {
      const { error } = await supabase.from('transferencias_lote').update(patch).eq('id', atual.id);
      if (error) throw error;
      return true;
    }

    if (!db) throw new Error('Banco de dados indisponível.');
    db.prepare(`
      UPDATE transferencias_lote
      SET status = @status,
          responsavel_recebimento = @responsavel_recebimento,
          motorista = @motorista,
          veiculo_placa = @veiculo_placa,
          nota_fiscal = @nota_fiscal,
          observacoes = @observacoes,
          data_recebimento = @data_recebimento,
          atualizado_em = datetime('now', 'localtime')
      WHERE id = @id
    `).run({ ...patch, id: atual.id });
    return true;
  }

  /**
   * Exclui um romaneio (apenas registro do documento — movimentações já efetivadas ficam no histórico para auditoria)
   */
  static async excluir(id) {
    const idNum = parseInt(id, 10);
    if (!idNum) throw new Error('ID inválido.');

    if (isSupabase && supabase) {
      const { error } = await supabase.from('transferencias_lote').delete().eq('id', idNum);
      if (error) throw error;
      return true;
    }
    if (!db) throw new Error('Banco de dados indisponível.');
    db.prepare('DELETE FROM transferencias_lote WHERE id = ?').run(idNum);
    return true;
  }
}

module.exports = TransferenciaLote;
