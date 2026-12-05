const Produto = require('../models/Produto');
const Movimentacao = require('../models/Movimentacao');
const Colaborador = require('../models/Colaborador');
const { getEscopoObra } = require('../middleware/obraContext');
const {
  gerarUrlFichaPublica,
  normalizarTelefoneWhatsApp,
  montarLinkWhatsApp,
  montarMensagemMovimentacao
} = require('../utils/fichaPublica');

class BalcaoController {
  /**
   * Página Principal do Balcão de Atendimento
   */
  static async index(req, res) {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      const { tipo, produto_id, colaborador_id, sucesso, erro, wa_mov } = req.query;
      const escopo = getEscopoObra(req);

      const [produtos, emprestimosPendentesRaw, movsRecentes, todosColaboradores] = await Promise.all([
        Produto.findAll(escopo),
        Movimentacao.findEmprestimosPendentes(escopo),
        Movimentacao.findAll({ ...escopo, limite: 120 }),
        Colaborador.listarComResumoFicha()
      ]);

      // Mapas rápidos para resolver telefone e link público da ficha de cada colaborador
      const colabById = new Map();
      const colabByNome = new Map();
      (todosColaboradores || []).forEach(c => {
        colabById.set(String(c.id), c);
        if (c.nome) colabByNome.set(String(c.nome).trim().toLowerCase(), c);
      });

      const resolverColaboradorMov = (m) => {
        if (!m) return null;
        if (m.colaborador_id && colabById.has(String(m.colaborador_id))) {
          return colabById.get(String(m.colaborador_id));
        }
        const nomeMov = String(m.colaborador || '').trim().toLowerCase();
        if (nomeMov && nomeMov !== 'balcão' && nomeMov !== 'balcao' && colabByNome.has(nomeMov)) {
          return colabByNome.get(nomeMov);
        }
        return null;
      };

      const enriquecerComWhatsApp = (m) => {
        const colab = resolverColaboradorMov(m);
        if (!colab) return { ...m, link_whatsapp: '', url_ficha_publica: '', tem_telefone_wa: false };
        const urlFicha = gerarUrlFichaPublica(req, colab.id);
        const linkWa = montarLinkWhatsApp(
          colab.telefone,
          montarMensagemMovimentacao({
            colaboradorNome: colab.nome,
            movimentacao: m,
            totalEmAberto: colab.ferramentasEmAberto,
            urlFicha
          })
        );
        return {
          ...m,
          colaborador_id_resolvido: colab.id,
          link_whatsapp: linkWa,
          url_ficha_publica: urlFicha,
          tem_telefone_wa: !!normalizarTelefoneWhatsApp(colab.telefone)
        };
      };

      const emprestimosPendentes = (emprestimosPendentesRaw || []).map(enriquecerComWhatsApp);

      const hojeYMD = new Date().toISOString().split('T')[0];
      const movsHoje = (movsRecentes || []).filter(m => String(m.criado_em || '').startsWith(hojeYMD));
      const estatisticas = {
        emprestimosAtivos: emprestimosPendentes.length,
        totalAtendimentosHoje: movsHoje.length,
        entradasHoje: movsHoje.filter(m => m.tipo === 'ENTRADA' || m.tipo === 'DEVOLUCAO').reduce((acc, m) => acc + Number(m.quantidade || 0), 0),
        saidasHoje: movsHoje.filter(m => m.tipo === 'SAIDA' || m.tipo === 'EMPRESTIMO').reduce((acc, m) => acc + Number(m.quantidade || 0), 0)
      };
      const ultimosAtendimentos = (movsRecentes || []).slice(0, 10).map(enriquecerComWhatsApp);

      // Comprovante instantâneo de WhatsApp para o último lançamento (quando redirecionado com ?wa_mov=ID)
      let waUltimoComprovante = null;
      if (wa_mov) {
        let movRecente = (movsRecentes || []).find(m => String(m.id) === String(wa_mov));
        if (!movRecente) {
          movRecente = await Movimentacao.findById(wa_mov).catch(() => null);
        }
        if (movRecente) {
          const colab = resolverColaboradorMov(movRecente);
          if (colab) {
            const urlFicha = gerarUrlFichaPublica(req, colab.id);
            const telNorm = normalizarTelefoneWhatsApp(colab.telefone);
            waUltimoComprovante = {
              movId: movRecente.id,
              colaboradorId: colab.id,
              colaboradorNome: colab.nome,
              telefone: colab.telefone || '',
              temTelefone: !!telNorm,
              produtoNome: movRecente.produto_nome || 'Item',
              tipo: movRecente.tipo,
              quantidade: movRecente.quantidade,
              unidade: movRecente.produto_unidade || 'UN',
              urlFichaPublica: urlFicha,
              linkWhatsapp: montarLinkWhatsApp(
                colab.telefone,
                montarMensagemMovimentacao({
                  colaboradorNome: colab.nome,
                  movimentacao: movRecente,
                  totalEmAberto: colab.ferramentasEmAberto,
                  urlFicha
                })
              )
            };
          }
        }
      }

      const colaboradores = (todosColaboradores || []).filter(c => c.status === 'ATIVO');

      let produtoPreSelecionado = null;
      if (produto_id) {
        produtoPreSelecionado = await Produto.findById(produto_id);
      }

      let colaboradorPreSelecionado = null;
      if (colaborador_id) {
        colaboradorPreSelecionado = await Colaborador.findById(colaborador_id);
      }

      res.render('balcao/index', {
        title: 'Balcão de Atendimento e Lançamentos',
        currentPage: 'balcao',
        produtos,
        colaboradores,
        emprestimosPendentes,
        estatisticas,
        ultimosAtendimentos,
        waUltimoComprovante,
        tipoPreSelecionado: tipo || 'SAIDA',
        produtoPreSelecionado,
        colaboradorPreSelecionado,
        sucesso: sucesso || null,
        erro: erro || null
      });
    } catch (error) {
      console.error('Erro ao carregar o Balcão:', error);
      res.status(500).render('layouts/erro', {
        title: 'Erro no Balcão',
        currentPage: 'balcao',
        mensagem: 'Não foi possível carregar a página do Balcão.',
        detalhes: error.message
      });
    }
  }

  /**
   * Processa o lançamento de uma operação no Balcão
   */
  static async registrar(req, res) {
    try {
      const { 
        produto_id, tipo, quantidade, colaborador, colaborador_id, responsavel, motivo, documento_ref 
      } = req.body;

      if (!produto_id) {
        throw new Error('Por favor, selecione um produto para realizar o lançamento.');
      }

      // Regras do nível Operador de Fichas: apenas lançamentos em fichas de colaboradores (sem entrada/reposição de estoque)
      if (req.user?.nivel_acesso === 'OPERADOR_FICHAS') {
        if (tipo === 'ENTRADA') {
          throw new Error('Acesso restrito: seu perfil (Operador de Fichas) permite apenas lançamentos em fichas de colaboradores (Saída, Empréstimo, Devolução ou Troca), não entrada/reposição de estoque.');
        }
        if (!colaborador_id && (!colaborador || !colaborador.trim())) {
          throw new Error('Para o perfil Operador de Fichas, é obrigatório selecionar o colaborador cuja ficha receberá o lançamento.');
        }
      }

      const qtd = parseInt(quantidade, 10);
      if (!qtd || qtd <= 0) {
        throw new Error('A quantidade deve ser um número maior que zero.');
      }

      // Validação estrita: impede saída, empréstimo ou troca de produto zerado ou saldo insuficiente
      if (tipo === 'SAIDA' || tipo === 'EMPRESTIMO' || tipo === 'TROCA') {
        const prod = await Produto.findById(parseInt(produto_id, 10));
        if (!prod) {
          throw new Error('Produto selecionado não foi encontrado no inventário.');
        }
        const un = prod.unidade_medida || 'UN';
        const op = tipo === 'EMPRESTIMO' ? 'empréstimo' : (tipo === 'TROCA' ? 'troca' : 'saída');
        if (Number(prod.quantidade) <= 0) {
          throw new Error(`Operação Bloqueada: O produto "${prod.nome}" está com estoque ZERADO (0 ${un}). Não é permitido realizar ${op} de itens zerados. Realize primeiro uma operação de Entrada para repor o estoque.`);
        }
        if (Number(prod.quantidade) < qtd) {
          throw new Error(`Saldo insuficiente para ${op === 'troca' ? 'a troca' : 'o ' + op}: O produto "${prod.nome}" possui apenas ${prod.quantidade} ${un} disponíveis em estoque, mas foi solicitada a movimentação de ${qtd} ${un}.`);
        }
      }

      const colabFinal = (colaborador && colaborador.trim()) ? colaborador.trim() : 'Balcão';

      const responsavelFinal = (responsavel && responsavel.trim())
        ? responsavel.trim()
        : (req.user?.nome || 'Almoxarife');

      const resultado = await Movimentacao.registrar({
        produto_id: parseInt(produto_id, 10),
        tipo,
        quantidade: qtd,
        colaborador: colabFinal,
        colaborador_id: colaborador_id ? parseInt(colaborador_id, 10) : null,
        responsavel: responsavelFinal,
        motivo: motivo ? motivo.trim() : null,
        documento_ref: documento_ref ? documento_ref.trim() : null
      });

      let textoSucesso = '';
      if (tipo === 'EMPRESTIMO') {
        textoSucesso = `Empréstimo de ${qtd} item(ns) de "${resultado.produto_nome}" registrado com sucesso para ${colabFinal}!`;
      } else if (tipo === 'DEVOLUCAO') {
        textoSucesso = `Devolução de ${qtd} item(ns) de "${resultado.produto_nome}" registrada com sucesso! Saldo restaurado: ${resultado.novo_saldo}.`;
      } else if (tipo === 'ENTRADA') {
        textoSucesso = `Entrada de ${qtd} item(ns) de "${resultado.produto_nome}" registrada com sucesso! Novo saldo: ${resultado.novo_saldo}.`;
      } else if (tipo === 'SAIDA') {
        textoSucesso = `Saída de ${qtd} item(ns) de "${resultado.produto_nome}" registrada com sucesso! Saldo restante: ${resultado.novo_saldo}.`;
      } else if (tipo === 'TROCA') {
        textoSucesso = `Troca de ${qtd} item(ns) de "${resultado.produto_nome}" registrada com sucesso! O novo item foi entregue ao colaborador com baixa no estoque. Saldo restante: ${resultado.novo_saldo}.`;
      } else {
        textoSucesso = `Operação de ${tipo} realizada com sucesso para "${resultado.produto_nome}"!`;
      }

      const qsWa = resultado && resultado.id ? `&wa_mov=${resultado.id}` : '';
      res.redirect('/balcao?sucesso=' + encodeURIComponent(textoSucesso) + qsWa);
    } catch (error) {
      console.error('Erro ao processar atendimento no Balcão:', error);
      res.redirect('/balcao?erro=' + encodeURIComponent(error.message));
    }
  }

  /**
   * Dá baixa direta em um empréstimo ativo (devolução com 1 clique)
   */
  static async devolver(req, res) {
    try {
      const { id } = req.params;
      const { responsavel, motivo, documento_ref } = req.body;

      const resultado = await Movimentacao.devolverEmprestimo(id, {
        responsavel: (responsavel && responsavel.trim()) ? responsavel.trim() : (req.user?.nome || 'Atendente do Balcão'),
        motivo: motivo ? motivo.trim() : 'Devolução de ferramenta no balcão',
        documento_ref: documento_ref ? documento_ref.trim() : null
      });

      const qsWa = resultado && resultado.id ? `&wa_mov=${resultado.id}` : '';
      res.redirect('/balcao?sucesso=' + encodeURIComponent(`Devolução da ferramenta "${resultado.produto_nome}" confirmada com sucesso! O estoque foi restaurado (Saldo: ${resultado.novo_saldo}).`) + qsWa);
    } catch (error) {
      console.error('Erro ao devolver empréstimo no Balcão:', error);
      res.redirect('/balcao?erro=' + encodeURIComponent(error.message));
    }
  }
}

module.exports = BalcaoController;
