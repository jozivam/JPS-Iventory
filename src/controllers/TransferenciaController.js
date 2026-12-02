const XLSX = require('xlsx');
const TransferenciaLote = require('../models/TransferenciaLote');
const Produto = require('../models/Produto');
const Obra = require('../models/Obra');
const { getEscopoObra } = require('../middleware/obraContext');

const STATUS_META = {
  RASCUNHO: { label: 'Rascunho (Montando)', bg: '#F1F5F9', color: '#475569', border: '#CBD5E1', icon: 'fa-file-pen' },
  EM_TRANSITO: { label: 'Em Trânsito / Enviado', bg: '#FEF3C7', color: '#92400E', border: '#FDE68A', icon: 'fa-truck-fast' },
  RECEBIDO: { label: 'Recebido no Destino', bg: '#D1FAE5', color: '#065F46', border: '#A7F3D0', icon: 'fa-circle-check' },
  CANCELADO: { label: 'Cancelado', bg: '#FEE2E2', color: '#991B1B', border: '#FECACA', icon: 'fa-ban' }
};

const CONDICAO_LABELS = {
  NOVO: 'Novo',
  BOM: 'Bom Estado',
  USADO: 'Usado',
  MANUTENCAO: 'P/ Manutenção',
  AVARIADO: 'Avariado'
};

function formatarDataBR(ymd) {
  if (!ymd) return '-';
  const m = String(ymd).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(ymd);
}

function parseItensBody(body = {}) {
  if (body.itens_json) {
    try {
      const parsed = JSON.parse(body.itens_json);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return [];
}

class TransferenciaController {
  /**
   * Central de Transferências & Romaneios de Envio em Lote
   */
  static async index(req, res) {
    try {
      const escopo = getEscopoObra(req);
      const filtros = {
        status: (req.query.status || 'TODOS').trim().toUpperCase(),
        tipo_destino: (req.query.tipo_destino || 'TODOS').trim().toUpperCase(),
        busca: (req.query.busca || '').trim()
      };

      const [resTodas, produtos, obrasComAlmox, proximoNumero, padrao] = await Promise.all([
        TransferenciaLote.listar({}, escopo),
        Produto.findAll(escopo),
        Obra.listarComAlmoxarifados({ incluirInativas: false }),
        TransferenciaLote.gerarProximoNumero(),
        Obra.getPadrao()
      ]);

      const todas = resTodas.transferencias || [];
      const tabelaAusente = !!resTodas.tabelaAusente;

      // Filtra em memória sobre todas para evitar consulta extra
      let filtradas = todas;
      if (filtros.status && filtros.status !== 'TODOS') {
        filtradas = filtradas.filter(t => t.status === filtros.status);
      }
      if (filtros.tipo_destino && filtros.tipo_destino !== 'TODOS') {
        filtradas = filtradas.filter(t => t.tipo_destino === filtros.tipo_destino);
      }
      if (filtros.busca) {
        const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
        const q = norm(filtros.busca);
        filtradas = filtradas.filter(t => {
          const cab = norm([t.numero, t.origem_exibicao, t.destino_nome, t.responsavel_envio, t.responsavel_recebimento, t.motorista, t.veiculo_placa, t.nota_fiscal, t.observacoes].join(' '));
          if (cab.includes(q)) return true;
          return (t.itens || []).some(it => norm(`${it.codigo_item} ${it.descricao} ${it.tag_patrimonio} ${it.observacao}`).includes(q));
        });
      }

      const kpis = {
        total: todas.length,
        rascunhos: todas.filter(t => t.status === 'RASCUNHO').length,
        emTransito: todas.filter(t => t.status === 'EM_TRANSITO').length,
        recebidos: todas.filter(t => t.status === 'RECEBIDO').length,
        totalUnidades: todas.filter(t => t.status !== 'CANCELADO').reduce((acc, t) => acc + (t.total_unidades || 0), 0)
      };

      // Lista plana de almoxarifados disponíveis como destino
      const almoxarifadosDestino = [];
      (obrasComAlmox || []).forEach(ob => {
        (ob.almoxarifados || []).forEach(al => {
          almoxarifadosDestino.push({
            id: al.id,
            obra_id: ob.id,
            obra_nome: ob.nome,
            nome: al.nome,
            label: `${ob.nome} › ${al.nome}`
          });
        });
      });

      const origemLabelAtiva = (res.locals.contextoObra && res.locals.contextoObra.labelAtivo)
        ? res.locals.contextoObra.labelAtivo
        : 'Almoxarifado Ativo';

      res.render('transferencias/index', {
        title: 'Transferências & Romaneios de Envio',
        currentPage: 'transferencias',
        tabelaAusente,
        transferencias: filtradas,
        kpis,
        filtros,
        almoxarifadosDestino,
        almoxarifadoOrigemPadraoId: escopo.almoxarifado_id || padrao.almoxarifado_id,
        origemLabelAtiva,
        produtos: (produtos || []).map(p => ({
          id: p.id,
          sku: p.sku || '',
          nome: p.nome || '',
          categoria: p.categoria || 'Outros',
          marca: p.marca || '',
          tag: p.tag || '',
          patrimonio: p.patrimonio || '',
          condicao: p.condicao || 'BOM',
          unidade: p.unidade_medida || 'UN',
          quantidade: Number(p.quantidade || 0),
          almoxarifado_id: p.almoxarifado_id || null
        })),
        proximoNumero,
        hojeYMD: TransferenciaLote.getHojeYMD(),
        statusMeta: STATUS_META,
        condicaoLabels: CONDICAO_LABELS,
        formatarDataBR,
        sucesso: req.query.sucesso || null,
        erro: req.query.erro || null
      });
    } catch (error) {
      console.error('Erro ao carregar Transferências & Romaneios:', error);
      res.status(500).render('layouts/erro', {
        title: 'Erro em Transferências',
        currentPage: 'transferencias',
        mensagem: 'Não foi possível carregar os romaneios de envio e transferência.',
        detalhes: error.message
      });
    }
  }

  /**
   * Cria um novo Romaneio / Transferência em Lote
   */
  static async store(req, res) {
    try {
      const escopo = getEscopoObra(req);
      const padrao = await Obra.getPadrao();
      const itens = parseItensBody(req.body);
      const efetivarEstoque = req.body.efetivar_estoque === '1';

      const id = await TransferenciaLote.criar({
        numero: req.body.numero,
        data_envio: req.body.data_envio,
        tipo_destino: req.body.tipo_destino || 'INTERNO',
        obra_origem_id: escopo.obra_id || padrao.obra_id,
        almoxarifado_origem_id: escopo.almoxarifado_id || padrao.almoxarifado_id,
        origem_nome: req.body.origem_nome || '',
        almoxarifado_destino_id: req.body.almoxarifado_destino_id || null,
        destino_nome: req.body.destino_nome || '',
        responsavel_envio: req.body.responsavel_envio || req.user?.nome || 'Almoxarifado',
        responsavel_recebimento: req.body.responsavel_recebimento || '',
        motorista: req.body.motorista || '',
        veiculo_placa: req.body.veiculo_placa || '',
        nota_fiscal: req.body.nota_fiscal || '',
        status: efetivarEstoque ? 'EM_TRANSITO' : 'RASCUNHO',
        observacoes: req.body.observacoes || ''
      }, itens, { efetivarEstoque });

      if (req.body.abrir_pdf === '1') {
        return res.redirect(`/transferencias/${id}/pdf?auto_print=1`);
      }

      const msg = efetivarEstoque
        ? 'Romaneio criado e estoque movimentado/transferido com sucesso!'
        : 'Rascunho de romaneio salvo! Quando estiver pronto, clique em "Despachar e Baixar Estoque".';
      res.redirect('/transferencias?sucesso=' + encodeURIComponent(msg));
    } catch (error) {
      console.error('Erro ao criar Romaneio de Transferência:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent(error.message || 'Erro ao criar romaneio.'));
    }
  }

  /**
   * Edita um romaneio (itens só podem ser alterados enquanto não tiver movimentado estoque)
   */
  static async update(req, res) {
    try {
      const itens = parseItensBody(req.body);
      await TransferenciaLote.atualizar(req.params.id, {
        numero: req.body.numero,
        data_envio: req.body.data_envio,
        tipo_destino: req.body.tipo_destino,
        almoxarifado_destino_id: req.body.almoxarifado_destino_id,
        destino_nome: req.body.destino_nome,
        responsavel_envio: req.body.responsavel_envio,
        responsavel_recebimento: req.body.responsavel_recebimento,
        motorista: req.body.motorista,
        veiculo_placa: req.body.veiculo_placa,
        nota_fiscal: req.body.nota_fiscal,
        status: req.body.status,
        observacoes: req.body.observacoes
      }, itens.length > 0 ? itens : null);

      if (req.body.efetivar_estoque === '1') {
        await TransferenciaLote.efetivarMovimentacaoEstoque(req.params.id, req.user?.nome || 'Almoxarifado');
      }

      if (req.body.abrir_pdf === '1') {
        return res.redirect(`/transferencias/${req.params.id}/pdf?auto_print=1`);
      }

      res.redirect('/transferencias?sucesso=' + encodeURIComponent('Romaneio de transferência atualizado com sucesso!'));
    } catch (error) {
      console.error('Erro ao atualizar Romaneio:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent(error.message || 'Erro ao atualizar romaneio.'));
    }
  }

  /**
   * Despacha um rascunho e efetiva a movimentação de estoque de todos os itens do lote
   */
  static async efetivar(req, res) {
    try {
      const info = await TransferenciaLote.efetivarMovimentacaoEstoque(req.params.id, req.user?.nome || 'Almoxarifado');
      const msg = info.jaMovimentado
        ? 'O estoque deste romaneio já havia sido movimentado anteriormente.'
        : `Romaneio despachado! ${info.itensMovimentados} item(ns) baixados/transferidos no estoque com sucesso.`;
      res.redirect('/transferencias?sucesso=' + encodeURIComponent(msg));
    } catch (error) {
      console.error('Erro ao efetivar movimentação do romaneio:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent(error.message || 'Erro ao baixar estoque do romaneio.'));
    }
  }

  /**
   * Atualização rápida de status / recebimento / dados de transporte
   */
  static async atualizarStatus(req, res) {
    try {
      await TransferenciaLote.atualizarStatus(req.params.id, {
        status: req.body.status,
        responsavel_recebimento: req.body.responsavel_recebimento,
        motorista: req.body.motorista,
        veiculo_placa: req.body.veiculo_placa,
        nota_fiscal: req.body.nota_fiscal,
        observacoes: req.body.observacoes
      });
      res.redirect('/transferencias?sucesso=' + encodeURIComponent('Acompanhamento do romaneio atualizado!'));
    } catch (error) {
      console.error('Erro ao atualizar status do romaneio:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent(error.message || 'Erro ao atualizar status.'));
    }
  }

  /**
   * Exclui um romaneio (Admin)
   */
  static async delete(req, res) {
    try {
      await TransferenciaLote.excluir(req.params.id);
      res.redirect('/transferencias?sucesso=' + encodeURIComponent('Romaneio removido com sucesso.'));
    } catch (error) {
      console.error('Erro ao excluir romaneio:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent(error.message || 'Erro ao remover romaneio.'));
    }
  }

  /**
   * Romaneio Oficial em PDF A4 pronto para impressão / envio por e-mail
   */
  static async pdf(req, res) {
    try {
      const transferencia = await TransferenciaLote.findById(req.params.id);
      if (!transferencia) {
        return res.redirect('/transferencias?erro=' + encodeURIComponent('Romaneio não encontrado.'));
      }

      res.render('transferencias/pdf', {
        title: `Romaneio de Transferência — ${transferencia.numero}`,
        transferencia,
        statusInfo: STATUS_META[transferencia.status] || STATUS_META.EM_TRANSITO,
        condicaoLabels: CONDICAO_LABELS,
        dataEnvioBR: formatarDataBR(transferencia.data_envio),
        emitidoEmBR: res.locals.formatDate ? res.locals.formatDate(new Date().toISOString()) : new Date().toLocaleString('pt-BR'),
        autoPrint: req.query.auto_print === '1'
      });
    } catch (error) {
      console.error('Erro ao gerar PDF do Romaneio:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent('Erro ao gerar PDF do romaneio.'));
    }
  }

  /**
   * Exporta o Romaneio de Transferência para Excel (.xlsx)
   */
  static async exportarExcel(req, res) {
    try {
      const trf = await TransferenciaLote.findById(req.params.id);
      if (!trf) {
        return res.redirect('/transferencias?erro=' + encodeURIComponent('Romaneio não encontrado.'));
      }

      const wb = XLSX.utils.book_new();
      const linhas = [
        ['ROMANEIO DE ENVIO / TRANSFERÊNCIA DE MATERIAIS'],
        [],
        ['Número da Guia', trf.numero, 'Data do Envio', formatarDataBR(trf.data_envio)],
        ['Origem', trf.origem_exibicao, 'Destino', trf.destino_nome],
        ['Responsável Envio', trf.responsavel_envio, 'Recebedor / Destinatário', trf.responsavel_recebimento || '-'],
        ['Motorista / Transp.', trf.motorista || '-', 'Veículo / Placa', trf.veiculo_placa || '-'],
        ['Nota Fiscal / Guia', trf.nota_fiscal || '-', 'Status', (STATUS_META[trf.status]?.label || trf.status)],
        [],
        ['RELAÇÃO DE ITENS ENVIADOS'],
        ['#', 'Código / SKU', 'Descrição do Material / Ferramenta', 'TAG / Patrimônio', 'Condição', 'Quantidade', 'Unidade', 'Observação']
      ];

      (trf.itens || []).forEach((it, idx) => {
        linhas.push([
          idx + 1,
          it.codigo_item || '-',
          it.descricao,
          it.tag_patrimonio || '-',
          CONDICAO_LABELS[it.condicao] || it.condicao || 'Bom Estado',
          Number(it.quantidade || 0),
          it.unidade || 'UN',
          it.observacao || ''
        ]);
      });

      linhas.push([]);
      linhas.push(['TOTAL DE ITENS:', (trf.itens || []).length, 'TOTAL DE UNIDADES:', trf.total_unidades]);
      if (trf.observacoes) {
        linhas.push(['OBSERVAÇÕES:', trf.observacoes]);
      }

      const ws = XLSX.utils.aoa_to_sheet(linhas);
      ws['!cols'] = [
        { wch: 18 },
        { wch: 18 },
        { wch: 42 },
        { wch: 20 },
        { wch: 15 },
        { wch: 13 },
        { wch: 10 },
        { wch: 30 }
      ];
      XLSX.utils.book_append_sheet(wb, ws, 'Romaneio_Envio');

      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const nomeArq = `${trf.numero.replace(/[^A-Za-z0-9_-]/g, '_')}.xlsx`;
      res.setHeader('Content-Disposition', `attachment; filename="${nomeArq}"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.send(buffer);
    } catch (error) {
      console.error('Erro ao exportar Excel do Romaneio:', error);
      res.redirect('/transferencias?erro=' + encodeURIComponent('Erro ao exportar planilha do romaneio.'));
    }
  }
}

module.exports = TransferenciaController;
