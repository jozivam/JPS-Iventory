const Produto = require('./Produto');
const Movimentacao = require('./Movimentacao');
const Colaborador = require('./Colaborador');
const Requisicao = require('./Requisicao');

class Dashboard {
  /**
   * Coleta e calcula todas as métricas essenciais em uma única rodada paralela (zero queries duplicadas!)
   */
  static async getMetricasCompletas(escopo = {}) {
    const [
      produtos,
      movimentacoesRecentes,
      emprestimosPendentes,
      todasRequisicoes,
      colaboradores
    ] = await Promise.all([
      Produto.findAll(escopo),
      Movimentacao.findAll({ ...escopo, limite: 200 }),
      Movimentacao.findEmprestimosPendentes(escopo),
      Requisicao.findAll({ status: 'TODAS', ...escopo, limite: 300 }),
      Colaborador.findAll({ status: 'ATIVO' })
    ]);

    const hojeYMD = new Date().toISOString().split('T')[0];
    const movsHoje = (movimentacoesRecentes || []).filter(m => String(m.criado_em || '').startsWith(hojeYMD));
    const estatisticasBalcao = {
      emprestimosAtivos: (emprestimosPendentes || []).length,
      totalAtendimentosHoje: movsHoje.length,
      entradasHoje: movsHoje.filter(m => m.tipo === 'ENTRADA' || m.tipo === 'DEVOLUCAO').reduce((acc, m) => acc + Number(m.quantidade || 0), 0),
      saidasHoje: movsHoje.filter(m => m.tipo === 'SAIDA' || m.tipo === 'EMPRESTIMO').reduce((acc, m) => acc + Number(m.quantidade || 0), 0)
    };

    const ultimasMovimentacoes = (movimentacoesRecentes || []).slice(0, 8);
    const requisicoesPendentes = (todasRequisicoes || []).filter(r => r.status === 'PENDENTE').slice(0, 15);
    const estatisticasRequisicoes = {
      pendentes: (todasRequisicoes || []).filter(r => r.status === 'PENDENTE').length,
      aprovadas: (todasRequisicoes || []).filter(r => r.status === 'APROVADA').length,
      recusadas: (todasRequisicoes || []).filter(r => r.status === 'RECUSADA').length,
      total: (todasRequisicoes || []).length
    };

    // Análise da Saúde do Estoque
    let totalItens = produtos.length;
    let totalUnidadesFisicas = 0;
    let itensNormais = 0;
    let itensBaixo = 0;
    let itensZerados = 0;
    const itensCriticos = [];

    // Distribuição por categoria
    const categoriasMap = {};

    produtos.forEach(p => {
      const qtd = Number(p.quantidade) || 0;
      const min = Number(p.estoque_minimo) || 0;
      totalUnidadesFisicas += qtd;

      const cat = p.categoria || 'Geral';
      if (!categoriasMap[cat]) {
        categoriasMap[cat] = { nome: cat, itens: 0, unidades: 0 };
      }
      categoriasMap[cat].itens += 1;
      categoriasMap[cat].unidades += qtd;

      if (qtd <= 0) {
        itensZerados++;
        itensCriticos.push({
          ...p,
          statusCritico: 'ZERADO',
          prioridade: 1
        });
      } else if (qtd <= min) {
        itensBaixo++;
        itensCriticos.push({
          ...p,
          statusCritico: 'BAIXO',
          prioridade: 2
        });
      } else {
        itensNormais++;
      }
    });

    // Ordena itens críticos: primeiro os zerados, depois os baixos
    itensCriticos.sort((a, b) => a.prioridade - b.prioridade || a.quantidade - b.quantidade);

    // % de Saúde do Estoque (0 a 100%)
    const percentualSaude = totalItens > 0 
      ? Math.round((itensNormais / totalItens) * 100) 
      : 100;

    let nivelSaude = 'EXCELENTE';
    let corSaude = '#10B981'; // verde
    if (percentualSaude < 70) {
      nivelSaude = 'CRÍTICO';
      corSaude = '#EF4444'; // vermelho
    } else if (percentualSaude < 85) {
      nivelSaude = 'ATENÇÃO';
      corSaude = '#F59E0B'; // amarelo/laranja
    } else if (percentualSaude < 95) {
      nivelSaude = 'BOM';
      corSaude = '#3B82F6'; // azul
    }

    const categoriasOrdenadas = Object.values(categoriasMap)
      .sort((a, b) => b.unidades - a.unidades)
      .slice(0, 6);

    return {
      saudeEstoque: {
        totalItens,
        totalUnidadesFisicas,
        itensNormais,
        itensBaixo,
        itensZerados,
        percentualSaude,
        nivelSaude,
        corSaude,
        itensCriticos: itensCriticos.slice(0, 8)
      },
      requisicoes: {
        pendentes: requisicoesPendentes,
        estatisticas: estatisticasRequisicoes
      },
      cautelas: {
        totalFerramentasEmCampo: emprestimosPendentes.reduce((acc, e) => acc + (Number(e.quantidade) || 0), 0),
        totalCautelasAtivas: emprestimosPendentes.length,
        ultimasCautelas: emprestimosPendentes.slice(0, 6)
      },
      atendimentosHoje: estatisticasBalcao,
      ultimasMovimentacoes,
      categoriasDestaque: categoriasOrdenadas,
      totalColaboradoresAtivos: colaboradores.length,
      _produtos: produtos,
      _colaboradores: colaboradores
    };
  }
}

module.exports = Dashboard;
