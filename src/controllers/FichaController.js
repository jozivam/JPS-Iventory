const xlsx = require('xlsx');
const Colaborador = require('../models/Colaborador');
const Movimentacao = require('../models/Movimentacao');
const {
  validarTokenFicha,
  gerarUrlFichaPublica,
  normalizarTelefoneWhatsApp,
  montarLinkWhatsApp,
  montarMensagemMovimentacao,
  montarMensagemResumoFicha
} = require('../utils/fichaPublica');

function normTextoBusca(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function filtrarMovimentacoesFicha(movimentacoes = [], { busca, produto_id, tipo, obra_id } = {}) {
  let lista = Array.isArray(movimentacoes) ? [...movimentacoes] : [];

  if (obra_id && String(obra_id).trim()) {
    const oid = String(obra_id).trim();
    lista = lista.filter(m => String(m.obra_id) === oid);
  }

  if (tipo && String(tipo).trim()) {
    const t = String(tipo).trim();
    lista = lista.filter(m => m.tipo === t);
  }

  if (produto_id && String(produto_id).trim()) {
    const pid = String(produto_id).trim();
    lista = lista.filter(m => String(m.produto_id) === pid);
  } else if (busca && String(busca).trim()) {
    const b = normTextoBusca(busca);
    lista = lista.filter(m =>
      normTextoBusca([
        m.produto_nome,
        m.produto_sku,
        m.motivo,
        m.documento_ref,
        m.responsavel,
        m.obra_nome,
        m.almoxarifado_nome
      ].join(' ')).includes(b)
    );
  }

  return lista;
}

function extrairItensUnicosFicha(movimentacoes = []) {
  const mapa = new Map();
  (movimentacoes || []).forEach(m => {
    if (!m.produto_id) return;
    const pid = String(m.produto_id);
    if (!mapa.has(pid)) {
      mapa.set(pid, {
        produto_id: m.produto_id,
        nome: m.produto_nome || 'Item',
        sku: m.produto_sku || '',
        categoria: m.produto_categoria || 'Outros',
        obra_nome: m.obra_nome || '',
        totalRegistros: 0
      });
    }
    mapa.get(pid).totalRegistros++;
  });
  return [...mapa.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

function calcularPendenciasOutrasObras(emprestimosAtivos = [], obraAtivaId = null) {
  if (!obraAtivaId) return [];
  return (emprestimosAtivos || []).filter(e => e.obra_id && String(e.obra_id) !== String(obraAtivaId));
}

function formatarDataHoraBR(dateStr) {
  if (!dateStr) return '-';
  const str = String(dateStr).trim();
  if (!str.includes('T') && !str.includes('Z') && !str.includes('+') && str.length >= 16) {
    return `${str.substring(8, 10)}/${str.substring(5, 7)}/${str.substring(0, 4)} ${str.substring(11, 16)}`;
  }
  const d = new Date(str);
  if (isNaN(d.getTime())) return str;
  const tz = process.env.APP_TIMEZONE || 'America/Cuiaba';
  try {
    return d.toLocaleDateString('pt-BR', { timeZone: tz }) + ' ' +
      d.toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  } catch (_) {
    return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
}

function slugArquivo(texto) {
  return String(texto || 'colaborador')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .substring(0, 40) || 'colaborador';
}

function statusCautelaTexto(m) {
  if (m.tipo === 'EMPRESTIMO') {
    return m.status_emprestimo === 'PENDENTE' ? 'Em Posse (Pendente)' : 'Devolvido';
  }
  if (m.tipo === 'SAIDA') return 'Consumido / Baixado';
  if (m.tipo === 'DEVOLUCAO') return 'Retorno ao Estoque';
  if (m.tipo === 'TROCA') return 'Troca Concluída';
  return 'Concluído';
}

class FichaController {
  /**
   * Página Principal de Controle de Fichas Globais de Colaboradores (Inter-Obras)
   */
  static async index(req, res) {
    try {
      const { colaborador_id, busca, produto_id, filtro_pendencia, tipo, obra_id, sucesso, erro } = req.query;

      // 1. Lista todos os colaboradores (GLOBAL em toda a empresa!)
      const colaboradoresComResumo = await Colaborador.listarComResumoFicha();

      const totalColaboradores = colaboradoresComResumo.length;
      const comPendencia = colaboradoresComResumo.filter(c => c.temPendencia).length;
      const totalFerramentasCauteladas = colaboradoresComResumo.reduce((acc, c) => acc + c.ferramentasEmAberto, 0);
      const totalSaidasRegistradas = colaboradoresComResumo.reduce((acc, c) => acc + c.totalSaidas, 0);

      const estatisticasGerais = {
        totalColaboradores,
        comPendencia,
        totalFerramentasCauteladas,
        totalSaidasRegistradas
      };

      // 2. Ficha individual GLOBAL (mostra movimentações e cautelas de TODAS as obras!)
      let colaboradorIdAlvo = colaborador_id ? String(colaborador_id).trim() : null;
      let dadosFicha = null;
      let pendenciasOutrasObras = [];
      let itensDaFicha = [];
      let urlFichaPublica = '';
      let linkWhatsappFicha = '';
      let telefoneWhatsappValido = false;

      if (colaboradorIdAlvo) {
        dadosFicha = await Colaborador.getFicha(colaboradorIdAlvo);
        const obraAtivaId = req.contextoObra ? req.contextoObra.obraId : null;
        pendenciasOutrasObras = calcularPendenciasOutrasObras(dadosFicha.emprestimosAtivos, obraAtivaId);

        if (dadosFicha && dadosFicha.colaborador) {
          const colab = dadosFicha.colaborador;
          const totalEmAberto = (dadosFicha.emprestimosAtivos || []).length;
          urlFichaPublica = gerarUrlFichaPublica(req, colab.id);
          telefoneWhatsappValido = !!normalizarTelefoneWhatsApp(colab.telefone);
          linkWhatsappFicha = montarLinkWhatsApp(
            colab.telefone,
            montarMensagemResumoFicha({
              colaborador: colab,
              emprestimosAtivos: dadosFicha.emprestimosAtivos || [],
              urlFicha: urlFichaPublica
            })
          );

          if (dadosFicha.emprestimosAtivos) {
            dadosFicha.emprestimosAtivos = dadosFicha.emprestimosAtivos.map(emp => ({
              ...emp,
              link_whatsapp: montarLinkWhatsApp(
                colab.telefone,
                montarMensagemMovimentacao({
                  colaboradorNome: colab.nome,
                  movimentacao: emp,
                  totalEmAberto,
                  urlFicha: urlFichaPublica
                })
              )
            }));
          }

          if (dadosFicha.movimentacoes) {
            itensDaFicha = extrairItensUnicosFicha(dadosFicha.movimentacoes);
            dadosFicha.movimentacoes = filtrarMovimentacoesFicha(dadosFicha.movimentacoes, { busca, produto_id, tipo, obra_id })
              .map(m => ({
                ...m,
                link_whatsapp: montarLinkWhatsApp(
                  colab.telefone,
                  montarMensagemMovimentacao({
                    colaboradorNome: colab.nome,
                    movimentacao: m,
                    totalEmAberto,
                    urlFicha: urlFichaPublica
                  })
                )
              }));
          }
        }
      }

      res.render('fichas/index', {
        title: (dadosFicha && dadosFicha.colaborador) ? `Ficha Global de ${dadosFicha.colaborador.nome} - Almoxarifado` : 'Controle de Ficha de Colaboradores (Global)',
        currentPage: 'fichas',
        colaboradores: colaboradoresComResumo,
        colaboradorAtual: dadosFicha ? dadosFicha.colaborador : null,
        estatisticasFicha: dadosFicha ? dadosFicha.estatisticasFicha : null,
        emprestimosAtivos: dadosFicha ? dadosFicha.emprestimosAtivos : [],
        movimentacoes: dadosFicha ? dadosFicha.movimentacoes : [],
        itensDaFicha,
        resumoPorObra: dadosFicha ? (dadosFicha.resumoPorObra || []) : [],
        pendenciasOutrasObras,
        estatisticasGerais,
        urlFichaPublica,
        linkWhatsappFicha,
        telefoneWhatsappValido,
        filtros: {
          colaborador_id: colaboradorIdAlvo || '',
          busca: busca || '',
          produto_id: produto_id || '',
          tipo: tipo || '',
          obra_id: obra_id || '',
          filtro_pendencia: filtro_pendencia || ''
        },
        sucesso: sucesso || null,
        erro: erro || null
      });
    } catch (error) {
      console.error('Erro ao carregar controle de fichas:', error);
      res.status(500).render('layouts/erro', {
        title: 'Erro no Controle de Fichas',
        currentPage: 'fichas',
        mensagem: 'Não foi possível carregar a página de Fichas de Colaboradores.',
        detalhes: error.message
      });
    }
  }

  /**
   * Versão Oficial A4 da Ficha Global do Colaborador (Exportar PDF / Imprimir e Assinar)
   */
  static async pdf(req, res) {
    try {
      const colaboradorId = req.params.colaborador_id;
      const { busca, produto_id, tipo, obra_id, auto_print } = req.query;

      const dadosFicha = await Colaborador.getFicha(colaboradorId);
      const movimentacoes = filtrarMovimentacoesFicha(dadosFicha.movimentacoes, { busca, produto_id, tipo, obra_id });

      const tz = process.env.APP_TIMEZONE || 'America/Cuiaba';
      const agora = new Date();
      let emitidoEm = agora.toLocaleDateString('pt-BR') + ' ' + agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      try {
        emitidoEm = agora.toLocaleDateString('pt-BR', { timeZone: tz }) + ' ' +
          agora.toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
      } catch (_) {}

      res.render('fichas/pdf', {
        title: `Ficha Global de ${dadosFicha.colaborador.nome} — PDF`,
        colaborador: dadosFicha.colaborador,
        estatisticasFicha: dadosFicha.estatisticasFicha,
        emprestimosAtivos: dadosFicha.emprestimosAtivos || [],
        resumoPorObra: dadosFicha.resumoPorObra || [],
        movimentacoes,
        filtros: {
          busca: busca || '',
          tipo: tipo || '',
          obra_id: obra_id || ''
        },
        emitidoEm,
        emitidoPor: req.user ? req.user.nome : 'Gestão de Almoxarifado',
        autoPrint: auto_print === '1',
        podeAssinar: !!(req.user && ['ADMIN', 'ALMOXARIFE', 'OPERADOR_FICHAS'].includes(req.user.nivel_acesso))
      });
    } catch (error) {
      console.error('Erro ao gerar PDF da ficha do colaborador:', error);
      res.redirect('/fichas?erro=' + encodeURIComponent('Não foi possível abrir o PDF da ficha: ' + error.message));
    }
  }

  /**
   * Exporta a Ficha Individual Global do Colaborador em Excel (.xlsx) com colunas de Obra e Almoxarifado
   */
  static async exportarExcel(req, res) {
    try {
      const colaboradorId = req.params.colaborador_id;
      const { busca, produto_id, tipo, obra_id } = req.query;

      const dadosFicha = await Colaborador.getFicha(colaboradorId);
      const colab = dadosFicha.colaborador;
      const est = dadosFicha.estatisticasFicha || {};
      const emprestimosAtivos = dadosFicha.emprestimosAtivos || [];
      const resumoPorObra = dadosFicha.resumoPorObra || [];
      const movimentacoes = filtrarMovimentacoesFicha(dadosFicha.movimentacoes, { busca, produto_id, tipo, obra_id });

      const wb = xlsx.utils.book_new();
      const addSheet = (nome, rows, widths) => {
        const safe = rows.length > 0 ? rows : [{ 'Aviso': 'Nenhum registro nesta seção.' }];
        const ws = xlsx.utils.json_to_sheet(safe);
        if (widths) ws['!cols'] = widths.map(wch => ({ wch }));
        xlsx.utils.book_append_sheet(wb, ws, nome.substring(0, 31));
      };

      const resumoRows = [
        { 'Campo': 'Documento', 'Informação': 'Ficha Individual Global de Cautela e Entrega de Materiais / EPIs (Todas as Obras)' },
        { 'Campo': 'Código da Ficha', 'Informação': `FICHA-${String(colab.id).padStart(4, '0')}` },
        { 'Campo': 'Colaborador', 'Informação': colab.nome || '' },
        { 'Campo': 'Matrícula', 'Informação': colab.matricula || 'Não informada' },
        { 'Campo': 'CPF / RG', 'Informação': colab.cpf_rg || 'Não informado' },
        { 'Campo': 'Cargo / Função', 'Informação': colab.cargo || 'Não informado' },
        { 'Campo': 'Departamento / Setor', 'Informação': colab.departamento || 'Geral' },
        { 'Campo': 'Obra Atual Vinculada', 'Informação': colab.obra_nome || 'Global / Sem obra fixa' },
        { 'Campo': 'Status', 'Informação': colab.status || 'ATIVO' },
        { 'Campo': 'Telefone / WhatsApp', 'Informação': colab.telefone || '-' },
        { 'Campo': 'E-mail', 'Informação': colab.email || '-' },
        { 'Campo': '---', 'Informação': '---' },
        { 'Campo': 'Obras com Histórico na Ficha', 'Informação': resumoPorObra.length },
        { 'Campo': 'Ferramentas em Posse (Global)', 'Informação': `${est.totalEmprestimosAtivosQtd || 0} un. (${est.totalEmprestimosPendentesCount || 0} cautela(s))` },
        { 'Campo': 'Baixas / Consumo (Global)', 'Informação': `${est.totalSaidasQtd || 0} item(ns)` },
        { 'Campo': 'Devoluções Realizadas (Global)', 'Informação': `${est.totalDevolucoesQtd || 0} item(ns)` },
        { 'Campo': 'Total de Lançamentos Listados', 'Informação': movimentacoes.length },
        { 'Campo': '---', 'Informação': '---' },
        { 'Campo': 'Assinatura Digital do Colaborador', 'Informação': colab.assinatura_colaborador ? `Assinado em ${formatarDataHoraBR(colab.assinatura_colaborador_em)}` : 'Pendente / Assinar no PDF' },
        { 'Campo': 'Assinatura Digital do Responsável', 'Informação': colab.assinatura_responsavel ? `${colab.assinatura_responsavel_nome || 'Almoxarifado'} em ${formatarDataHoraBR(colab.assinatura_responsavel_em)}` : 'Pendente / Assinar no PDF' },
        { 'Campo': 'Emitido Por', 'Informação': req.user ? req.user.nome : 'Almoxarifado' },
        { 'Campo': 'Data / Hora de Emissão', 'Informação': formatarDataHoraBR(new Date().toISOString()) }
      ];

      const porObraRows = resumoPorObra.map(o => ({
        'Código Obra': o.obra_codigo || '',
        'Obra / Canteiro': o.obra_nome || '',
        'Ferramentas em Posse': o.cautelasAbertasQtd || 0,
        'Baixas / Consumo': o.saidasQtd || 0,
        'Devoluções': o.devolucoesQtd || 0,
        'Total de Lançamentos': o.totalLancamentos || 0,
        'Situação na Obra': (o.cautelasAbertasQtd > 0) ? 'PENDENTE DEVOLUÇÃO' : 'REGULAR'
      }));

      const cautelasRows = emprestimosAtivos.map(emp => ({
        'Canteiro / Obra': emp.obra_nome || 'Obra Principal',
        'Data Retirada': formatarDataHoraBR(emp.criado_em),
        'SKU': emp.produto_sku || '',
        'Ferramenta / Equipamento': emp.produto_nome || '',
        'Categoria': emp.produto_categoria || '',
        'Quantidade': Number(emp.quantidade || 0),
        'Unidade': emp.produto_unidade || 'UN',
        'Atendente': emp.responsavel || 'Almoxarife',
        'Motivo / Obra': emp.motivo || '',
        'Documento Ref.': emp.documento_ref || ''
      }));

      const extratoRows = movimentacoes.map(m => ({
        'Data & Hora': formatarDataHoraBR(m.criado_em),
        'Canteiro / Obra': m.obra_nome || 'Obra Principal',
        'Operação': m.tipo || '',
        'SKU': m.produto_sku || '',
        'Produto / Material': m.produto_nome || '',
        'Categoria': m.produto_categoria || '',
        'Quantidade': Number(m.quantidade || 0),
        'Unidade': m.produto_unidade || 'UN',
        'Atendente': m.responsavel || 'Almoxarife',
        'Motivo / Finalidade': m.motivo || 'Atendimento de rotina',
        'Doc / NF / OS': m.documento_ref || '',
        'Situação / Cautela': statusCautelaTexto(m)
      }));

      addSheet('Resumo da Ficha', resumoRows, [38, 56]);
      addSheet('Histórico por Obra', porObraRows, [14, 34, 22, 18, 14, 20, 22]);
      addSheet('Ferramentas em Posse', cautelasRows, [28, 18, 16, 38, 18, 12, 10, 22, 28, 16]);
      addSheet('Extrato da Ficha', extratoRows, [18, 28, 14, 16, 38, 18, 12, 10, 22, 32, 16, 22]);

      const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const hoje = new Date().toISOString().split('T')[0];
      const nomeSlug = slugArquivo(colab.nome);

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="ficha_global_${nomeSlug}_${hoje}.xlsx"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (error) {
      console.error('Erro ao exportar ficha para Excel:', error);
      res.redirect('/fichas?erro=' + encodeURIComponent('Erro ao exportar ficha para Excel: ' + error.message));
    }
  }

  /**
   * Salva ou limpa a assinatura digital na ficha do colaborador (AJAX JSON)
   */
  static async salvarAssinatura(req, res) {
    try {
      const colaboradorId = req.params.colaborador_id;
      const { papel, assinatura_base64, cpf_rg, responsavel_nome } = req.body || {};

      const nomeResp = responsavel_nome && String(responsavel_nome).trim()
        ? String(responsavel_nome).trim()
        : (req.user ? req.user.nome : 'Gestão de Almoxarifado');

      const resultado = await Colaborador.salvarAssinatura(colaboradorId, {
        papel,
        assinatura_base64,
        cpf_rg,
        responsavel_nome: nomeResp
      });

      return res.json({
        sucesso: true,
        salvoNoBanco: resultado.salvoNoBanco,
        aviso: resultado.aviso || null,
        dados: resultado.dados,
        dataFormatada: resultado.dados.assinatura_colaborador_em
          ? formatarDataHoraBR(resultado.dados.assinatura_colaborador_em)
          : (resultado.dados.assinatura_responsavel_em ? formatarDataHoraBR(resultado.dados.assinatura_responsavel_em) : null)
      });
    } catch (error) {
      console.error('Erro ao salvar assinatura digital da ficha:', error);
      return res.status(400).json({
        sucesso: false,
        erro: error.message || 'Falha ao salvar assinatura digital.'
      });
    }
  }

  /**
   * Visualização Externa Pública (Somente Leitura) da Ficha do Colaborador
   * Acessada pelo link enviado no WhatsApp: /minha-ficha/:token
   */
  static async publica(req, res) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    try {
      const colaboradorId = validarTokenFicha(req.params.token);
      if (!colaboradorId) {
        return res.status(404).render('fichas/publica', {
          title: 'Link Inválido — JPS Almoxarifado',
          colaborador: null,
          estatisticasFicha: null,
          emprestimosAtivos: [],
          movimentacoes: [],
          atualizadoEm: formatarDataHoraBR(new Date().toISOString()),
          formatarDataHoraBR,
          erro: 'Este link de ficha é inválido ou expirou. Peça um link atualizado ao almoxarife.'
        });
      }

      const dadosFicha = await Colaborador.getFicha(colaboradorId);
      const colabSeguro = {
        id: dadosFicha.colaborador.id,
        nome: dadosFicha.colaborador.nome,
        matricula: dadosFicha.colaborador.matricula || '',
        cargo: dadosFicha.colaborador.cargo || '',
        departamento: dadosFicha.colaborador.departamento || '',
        status: dadosFicha.colaborador.status || 'ATIVO'
      };

      return res.render('fichas/publica', {
        title: `Minha Ficha — ${colabSeguro.nome} | JPS Almoxarifado`,
        colaborador: colabSeguro,
        estatisticasFicha: dadosFicha.estatisticasFicha || null,
        emprestimosAtivos: dadosFicha.emprestimosAtivos || [],
        movimentacoes: dadosFicha.movimentacoes || [],
        atualizadoEm: formatarDataHoraBR(new Date().toISOString()),
        formatarDataHoraBR,
        erro: null
      });
    } catch (error) {
      console.error('Erro ao exibir ficha pública:', error);
      return res.status(404).render('fichas/publica', {
        title: 'Ficha Indisponível — JPS Almoxarifado',
        colaborador: null,
        estatisticasFicha: null,
        emprestimosAtivos: [],
        movimentacoes: [],
        atualizadoEm: formatarDataHoraBR(new Date().toISOString()),
        formatarDataHoraBR,
        erro: 'Não foi possível carregar esta ficha no momento.'
      });
    }
  }
}

module.exports = FichaController;
