const XLSX = require('xlsx');
const RequisicaoCompra = require('../models/RequisicaoCompra');
const Produto = require('../models/Produto');
const Obra = require('../models/Obra');
const { getEscopoObra } = require('../middleware/obraContext');

const STATUS_META = {
  RASCUNHO: { label: 'Rascunho', bg: '#F1F5F9', color: '#475569', border: '#CBD5E1', icon: 'fa-file-pen' },
  ENVIADA: { label: 'Enviada p/ Compra', bg: '#EEF2FF', color: '#3730A3', border: '#C7D2FE', icon: 'fa-paper-plane' },
  APROVADA: { label: 'Aprovada', bg: '#E0F2FE', color: '#0369A1', border: '#BAE6FD', icon: 'fa-thumbs-up' },
  COMPRADA: { label: 'Pedido Emitido', bg: '#FEF3C7', color: '#92400E', border: '#FDE68A', icon: 'fa-cart-shopping' },
  RECEBIDA_PARCIAL: { label: 'Recebida Parcial', bg: '#FFEDD5', color: '#C2410C', border: '#FED7AA', icon: 'fa-truck-ramp-box' },
  RECEBIDA: { label: 'Recebida Total', bg: '#D1FAE5', color: '#065F46', border: '#A7F3D0', icon: 'fa-circle-check' },
  CANCELADA: { label: 'Cancelada', bg: '#FEE2E2', color: '#991B1B', border: '#FECACA', icon: 'fa-ban' }
};

const PRIORIDADE_META = {
  BAIXA: { label: 'Baixa', bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' },
  NORMAL: { label: 'Normal', bg: '#EEF2FF', color: '#3730A3', border: '#C7D2FE' },
  ALTA: { label: 'Alta', bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' },
  URGENTE: { label: 'Urgente', bg: '#FEE2E2', color: '#B91C1C', border: '#FECACA' }
};

function formatarDataBR(ymd) {
  if (!ymd) return '-';
  const s = String(ymd).trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  return s;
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

class CompraController {
  /**
   * Central de Requisições de Compra
   */
  static async index(req, res) {
    try {
      const escopo = getEscopoObra(req);
      const filtros = {
        status: (req.query.status || 'TODOS').trim().toUpperCase(),
        prioridade: (req.query.prioridade || 'TODAS').trim().toUpperCase(),
        busca: (req.query.busca || '').trim()
      };

      const [resultadoTodas, produtos, proximoNumero] = await Promise.all([
        RequisicaoCompra.listar({}, escopo),
        Produto.findAll(escopo),
        RequisicaoCompra.gerarProximoNumero()
      ]);

      const todas = resultadoTodas.requisicoes || [];
      const tabelaAusente = !!resultadoTodas.tabelaAusente;

      // Aplica filtros sobre 'todas' para evitar consulta duplicada
      let filtradas = todas;
      if (filtros.status && filtros.status !== 'TODOS') {
        filtradas = filtradas.filter(r => r.status === filtros.status);
      }
      if (filtros.prioridade && filtros.prioridade !== 'TODAS') {
        filtradas = filtradas.filter(r => r.prioridade === filtros.prioridade);
      }
      if (filtros.busca) {
        const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
        const q = norm(filtros.busca);
        filtradas = filtradas.filter(r => {
          const cab = norm([r.numero, r.solicitante, r.setor, r.centro_custo, r.numero_pedido_erp, r.fornecedor, r.obra_nome, r.observacoes].join(' '));
          if (cab.includes(q)) return true;
          return (r.itens || []).some(it => norm(`${it.codigo_item} ${it.descricao} ${it.justificativa}`).includes(q));
        });
      }

      const kpis = {
        total: todas.length,
        aguardando: todas.filter(r => r.status === 'RASCUNHO' || r.status === 'ENVIADA').length,
        emAndamento: todas.filter(r => r.status === 'APROVADA' || r.status === 'COMPRADA' || r.status === 'RECEBIDA_PARCIAL').length,
        recebidas: todas.filter(r => r.status === 'RECEBIDA').length,
        totalItens: todas.filter(r => r.status !== 'CANCELADA').reduce((acc, r) => acc + (r.total_itens || 0), 0)
      };

      // Produtos críticos (zerados ou baixos) para atalho de reposição rápida
      const produtosCriticos = (produtos || [])
        .filter(p => Number(p.quantidade || 0) <= Number(p.estoque_minimo || 0))
        .slice(0, 40)
        .map(p => ({
          id: p.id,
          sku: p.sku || '',
          nome: p.nome || '',
          unidade: p.unidade_medida || 'UN',
          quantidade: Number(p.quantidade || 0),
          estoque_minimo: Number(p.estoque_minimo || 0),
          sugestao: Math.max(1, Number(p.estoque_minimo || 0) * 2 - Number(p.quantidade || 0))
        }));

      res.render('compras/index', {
        title: 'Requisições de Compra',
        currentPage: 'compras',
        tabelaAusente,
        requisicoes: filtradas,
        kpis,
        filtros,
        produtos: (produtos || []).map(p => ({
          id: p.id,
          sku: p.sku || '',
          nome: p.nome || '',
          categoria: p.categoria || 'Outros',
          marca: p.marca || '',
          unidade: p.unidade_medida || 'UN',
          quantidade: Number(p.quantidade || 0),
          estoque_minimo: Number(p.estoque_minimo || 0)
        })),
        produtosCriticos,
        proximoNumero,
        hojeYMD: RequisicaoCompra.getHojeYMD(),
        statusMeta: STATUS_META,
        prioridadeMeta: PRIORIDADE_META,
        formatarDataBR,
        sucesso: req.query.sucesso || null,
        erro: req.query.erro || null
      });
    } catch (error) {
      console.error('Erro ao carregar Requisições de Compra:', error);
      res.status(500).render('layouts/erro', {
        title: 'Erro em Requisições de Compra',
        currentPage: 'compras',
        mensagem: 'Não foi possível carregar as requisições de compra.',
        detalhes: error.message
      });
    }
  }

  /**
   * Cria nova Requisição de Compra
   */
  static async store(req, res) {
    try {
      const escopo = getEscopoObra(req);
      const padrao = await Obra.getPadrao();
      const itens = parseItensBody(req.body);

      const id = await RequisicaoCompra.criar({
        numero: req.body.numero,
        data_solicitacao: req.body.data_solicitacao,
        solicitante: req.body.solicitante || req.user?.nome || 'Almoxarifado',
        solicitante_id: req.user?.id || null,
        setor: req.body.setor || 'Campo / Obra',
        centro_custo: req.body.centro_custo || '',
        prioridade: req.body.prioridade || 'NORMAL',
        status: req.body.status || 'ENVIADA',
        numero_pedido_erp: req.body.numero_pedido_erp || '',
        fornecedor: req.body.fornecedor || '',
        email_destino: req.body.email_destino || '',
        observacoes: req.body.observacoes || '',
        obra_id: escopo.obra_id || padrao.obra_id,
        almoxarifado_id: escopo.almoxarifado_id || padrao.almoxarifado_id
      }, itens);

      if (req.body.abrir_pdf === '1') {
        return res.redirect(`/compras/${id}/pdf?auto_print=1`);
      }

      res.redirect('/compras?sucesso=' + encodeURIComponent('Requisição de compra registrada com sucesso!'));
    } catch (error) {
      console.error('Erro ao criar Requisição de Compra:', error);
      res.redirect('/compras?erro=' + encodeURIComponent(error.message || 'Erro ao registrar requisição de compra.'));
    }
  }

  /**
   * Edita cabeçalho e itens de uma Requisição de Compra existente
   */
  static async update(req, res) {
    try {
      const itens = parseItensBody(req.body);
      await RequisicaoCompra.atualizar(req.params.id, {
        numero: req.body.numero,
        data_solicitacao: req.body.data_solicitacao,
        solicitante: req.body.solicitante,
        setor: req.body.setor,
        centro_custo: req.body.centro_custo,
        prioridade: req.body.prioridade,
        status: req.body.status,
        numero_pedido_erp: req.body.numero_pedido_erp,
        fornecedor: req.body.fornecedor,
        email_destino: req.body.email_destino,
        observacoes: req.body.observacoes
      }, itens.length > 0 ? itens : null);

      if (req.body.abrir_pdf === '1') {
        return res.redirect(`/compras/${req.params.id}/pdf?auto_print=1`);
      }

      res.redirect('/compras?sucesso=' + encodeURIComponent('Requisição de compra atualizada com sucesso!'));
    } catch (error) {
      console.error('Erro ao atualizar Requisição de Compra:', error);
      res.redirect('/compras?erro=' + encodeURIComponent(error.message || 'Erro ao atualizar requisição de compra.'));
    }
  }

  /**
   * Atualiza rapidamente o status, número do pedido ERP, fornecedor e observações
   */
  static async atualizarStatus(req, res) {
    try {
      await RequisicaoCompra.atualizarStatus(req.params.id, {
        status: req.body.status,
        numero_pedido_erp: req.body.numero_pedido_erp,
        fornecedor: req.body.fornecedor,
        email_destino: req.body.email_destino,
        observacoes: req.body.observacoes
      });
      res.redirect('/compras?sucesso=' + encodeURIComponent('Status da requisição de compra atualizado!'));
    } catch (error) {
      console.error('Erro ao atualizar status da Requisição de Compra:', error);
      res.redirect('/compras?erro=' + encodeURIComponent(error.message || 'Erro ao atualizar status.'));
    }
  }

  /**
   * Exclui uma Requisição de Compra
   */
  static async delete(req, res) {
    try {
      await RequisicaoCompra.excluir(req.params.id);
      res.redirect('/compras?sucesso=' + encodeURIComponent('Requisição de compra removida com sucesso.'));
    } catch (error) {
      console.error('Erro ao excluir Requisição de Compra:', error);
      res.redirect('/compras?erro=' + encodeURIComponent(error.message || 'Erro ao remover requisição de compra.'));
    }
  }

  /**
   * Documento PDF oficial A4 (FORMULÁRIO DE REQUISIÇÃO DE MATERIAIS) pronto para salvar e enviar por e-mail
   */
  static async pdf(req, res) {
    try {
      const requisicao = await RequisicaoCompra.findById(req.params.id);
      if (!requisicao) {
        return res.redirect('/compras?erro=' + encodeURIComponent('Requisição de compra não encontrada.'));
      }

      res.render('compras/pdf', {
        title: `Formulário de Requisição de Materiais — ${requisicao.numero}`,
        requisicao,
        statusInfo: STATUS_META[requisicao.status] || STATUS_META.ENVIADA,
        prioridadeInfo: PRIORIDADE_META[requisicao.prioridade] || PRIORIDADE_META.NORMAL,
        dataSolicitacaoBR: formatarDataBR(requisicao.data_solicitacao),
        emitidoEmBR: res.locals.formatDate ? res.locals.formatDate(new Date().toISOString()) : new Date().toLocaleString('pt-BR'),
        autoPrint: req.query.auto_print === '1'
      });
    } catch (error) {
      console.error('Erro ao gerar PDF da Requisição de Compra:', error);
      res.redirect('/compras?erro=' + encodeURIComponent('Erro ao gerar o documento PDF da requisição.'));
    }
  }

  /**
   * Exporta uma Requisição de Compra individual para Excel (.xlsx)
   */
  static async exportarExcel(req, res) {
    try {
      const requisicao = await RequisicaoCompra.findById(req.params.id);
      if (!requisicao) {
        return res.redirect('/compras?erro=' + encodeURIComponent('Requisição de compra não encontrada.'));
      }

      const wb = XLSX.utils.book_new();
      const resumo = [
        ['FORMULÁRIO DE REQUISIÇÃO DE MATERIAIS'],
        [],
        ['Número da Requisição', requisicao.numero, 'Data da Solicitação', formatarDataBR(requisicao.data_solicitacao)],
        ['Solicitante', requisicao.solicitante, 'Setor / Departamento', requisicao.setor || 'Campo / Obra'],
        ['Centro de Custo / Obra', requisicao.centro_custo || requisicao.obra_nome || '-', 'Prioridade', (PRIORIDADE_META[requisicao.prioridade]?.label || requisicao.prioridade)],
        ['Status', (STATUS_META[requisicao.status]?.label || requisicao.status), 'Nº Pedido ERP', requisicao.numero_pedido_erp || '-'],
        ['Fornecedor', requisicao.fornecedor || '-', 'Canteiro / Obra', requisicao.obra_nome || '-'],
        [],
        ['ITENS REQUISITADOS'],
        ['Item', 'Descrição do Produto / Material', 'Unidade', 'Solicitado', 'Em Estoque', 'Justificativa / Aplicação']
      ];

      (requisicao.itens || []).forEach(it => {
        resumo.push([
          it.codigo_item || '-',
          it.descricao,
          it.unidade || 'UN',
          Number(it.quantidade_solicitada || 0),
          Number(it.quantidade_estoque || 0),
          it.justificativa || ''
        ]);
      });

      if (requisicao.observacoes) {
        resumo.push([]);
        resumo.push(['Observações Gerais:', requisicao.observacoes]);
      }

      const ws = XLSX.utils.aoa_to_sheet(resumo);
      ws['!cols'] = [
        { wch: 22 },
        { wch: 44 },
        { wch: 16 },
        { wch: 14 },
        { wch: 14 },
        { wch: 36 }
      ];
      XLSX.utils.book_append_sheet(wb, ws, 'Requisicao_Compra');

      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const nomeArq = `${requisicao.numero.replace(/[^A-Za-z0-9_-]/g, '_')}.xlsx`;
      res.setHeader('Content-Disposition', `attachment; filename="${nomeArq}"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.send(buffer);
    } catch (error) {
      console.error('Erro ao exportar Excel da Requisição de Compra:', error);
      res.redirect('/compras?erro=' + encodeURIComponent('Erro ao exportar planilha da requisição.'));
    }
  }
}

module.exports = CompraController;
