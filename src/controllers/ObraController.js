const Obra = require('../models/Obra');
const Produto = require('../models/Produto');
const { definirCookieContexto } = require('../middleware/obraContext');

function safeReturnUrl(url) {
  if (!url || typeof url !== 'string') return '/';
  const t = url.trim();
  if (!t.startsWith('/') || t.startsWith('//') || t.startsWith('/\\')) return '/';
  return t;
}

class ObraController {
  /**
   * Troca a Obra / Almoxarifado ativo no cookie do usuário (via Topbar ou botão "Acessar Estoque")
   */
  static async trocarContexto(req, res) {
    try {
      const { destino_ctx, obra_id, almoxarifado_id, redirect_to } = req.body || {};
      const isAdmin = req.user && req.user.nivel_acesso === 'ADMIN';

      let alvoObraId = null;
      let alvoAlmoxId = null;

      if (destino_ctx) {
        const val = String(destino_ctx).trim();
        if (val === 'ALL') {
          alvoObraId = null;
          alvoAlmoxId = null;
        } else if (val.startsWith('OBRA:')) {
          alvoObraId = parseInt(val.split(':')[1], 10) || null;
          alvoAlmoxId = null;
        } else if (val.startsWith('ALMOX:')) {
          const parts = val.split(':');
          alvoObraId = parseInt(parts[1], 10) || null;
          alvoAlmoxId = parseInt(parts[2], 10) || null;
        }
      } else {
        alvoObraId = obra_id ? parseInt(obra_id, 10) : null;
        alvoAlmoxId = almoxarifado_id ? parseInt(almoxarifado_id, 10) : null;
      }

      // Garante segurança: usuário não-ADMIN só pode alternar almoxarifados dentro da própria obra
      if (!isAdmin) {
        const minhaObraId = req.user && req.user.obra_id ? Number(req.user.obra_id) : (req.contextoObra?.padraoObraId || 1);
        alvoObraId = minhaObraId;
        if (req.user && req.user.almoxarifado_id) {
          alvoAlmoxId = Number(req.user.almoxarifado_id);
        }
      }

      definirCookieContexto(req, res, { obra_id: alvoObraId, almoxarifado_id: alvoAlmoxId });
      return res.redirect(safeReturnUrl(redirect_to || req.headers.referer && new URL(req.headers.referer).pathname || '/'));
    } catch (error) {
      console.error('Erro ao trocar contexto de obra:', error);
      return res.redirect('/');
    }
  }

  /**
   * Painel Gerencial de Obras, Almoxarifados e Transferências (ADM Geral)
   */
  static async index(req, res) {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const { sucesso, erro } = req.query;
      const [{ obras, totaisEmpresa }, todosProdutos] = await Promise.all([
        Obra.listarResumoConsolidado({ forceRefresh: true }),
        Produto.findAll()
      ]);

      const produtosComSaldo = (todosProdutos || []).filter(p => Number(p.quantidade || 0) > 0);
      const todosAlmoxarifadosAtivos = [];
      for (const o of obras) {
        if (o.status !== 'ATIVA') continue;
        for (const a of (o.almoxarifados || [])) {
          if (a.status !== 'ATIVO') continue;
          todosAlmoxarifadosAtivos.push({
            id: a.id,
            codigo: a.codigo,
            nome: a.nome,
            obra_id: o.id,
            obra_nome: o.nome,
            obra_codigo: o.codigo
          });
        }
      }

      res.render('obras/index', {
        title: 'Gestão de Obras & Almoxarifados',
        currentPage: 'obras',
        obras,
        totaisEmpresa,
        produtosComSaldo,
        todosAlmoxarifadosAtivos,
        sucesso: sucesso || null,
        erro: erro || null
      });
    } catch (error) {
      console.error('Erro ao carregar painel de obras:', error);
      res.status(500).render('layouts/erro', {
        title: 'Erro em Obras & Almoxarifados',
        currentPage: 'obras',
        mensagem: 'Não foi possível carregar o painel de obras e almoxarifados.',
        detalhes: error.message
      });
    }
  }

  /**
   * Cadastra nova obra (+ 1º almoxarifado automático)
   */
  static async store(req, res) {
    try {
      const { codigo, nome, cidade_uf, responsavel, status, observacoes, almoxarifado_inicial_nome } = req.body;
      const obra = await Obra.create({
        codigo,
        nome,
        cidade_uf,
        responsavel,
        status,
        observacoes,
        almoxarifado_inicial_nome
      });
      res.redirect('/obras?sucesso=' + encodeURIComponent(`Obra "${obra.nome}" (${obra.codigo}) cadastrada com sucesso!`));
    } catch (error) {
      console.error('Erro ao criar obra:', error);
      res.redirect('/obras?erro=' + encodeURIComponent(error.message));
    }
  }

  /**
   * Atualiza dados de uma obra
   */
  static async update(req, res) {
    try {
      const { id } = req.params;
      const { codigo, nome, cidade_uf, responsavel, status, observacoes } = req.body;
      await Obra.update(id, { codigo, nome, cidade_uf, responsavel, status, observacoes });
      res.redirect('/obras?sucesso=' + encodeURIComponent(`Obra "${nome}" atualizada com sucesso!`));
    } catch (error) {
      console.error('Erro ao atualizar obra:', error);
      res.redirect('/obras?erro=' + encodeURIComponent(error.message));
    }
  }

  /**
   * Cadastra um novo almoxarifado dentro de uma obra
   */
  static async storeAlmoxarifado(req, res) {
    try {
      const { obra_id, codigo, nome, responsavel, localizacao, status } = req.body;
      const almox = await Obra.createAlmoxarifado({ obra_id, codigo, nome, responsavel, localizacao, status });
      res.redirect('/obras?sucesso=' + encodeURIComponent(`Almoxarifado "${almox.nome}" (${almox.codigo}) adicionado com sucesso!`));
    } catch (error) {
      console.error('Erro ao criar almoxarifado:', error);
      res.redirect('/obras?erro=' + encodeURIComponent(error.message));
    }
  }

  /**
   * Atualiza dados de um almoxarifado
   */
  static async updateAlmoxarifado(req, res) {
    try {
      const { id } = req.params;
      const { codigo, nome, responsavel, localizacao, status } = req.body;
      await Obra.updateAlmoxarifado(id, { codigo, nome, responsavel, localizacao, status });
      res.redirect('/obras?sucesso=' + encodeURIComponent(`Almoxarifado "${nome}" atualizado com sucesso!`));
    } catch (error) {
      console.error('Erro ao atualizar almoxarifado:', error);
      res.redirect('/obras?erro=' + encodeURIComponent(error.message));
    }
  }

  /**
   * Transfere saldo de material entre obras / almoxarifados
   */
  static async transferir(req, res) {
    const returnTo = safeReturnUrl((req.body && req.body.return_to) ? req.body.return_to : '/obras');
    const sep = returnTo.includes('?') ? '&' : '?';
    try {
      const { produto_origem_id, almoxarifado_destino_id, quantidade, motivo, documento_ref } = req.body;
      const respNome = req.user ? req.user.nome : 'ADM Geral';

      const info = await Obra.transferirEstoque({
        produto_origem_id,
        almoxarifado_destino_id,
        quantidade,
        responsavel: respNome,
        motivo,
        documento_ref
      });

      res.redirect(returnTo + sep + 'sucesso=' + encodeURIComponent(
        `Transferência concluída: ${info.quantidade} ${info.unidade} de "${info.produto}" enviado de ${info.origem} para ${info.destino} (Doc: ${info.documento_ref}).`
      ));
    } catch (error) {
      console.error('Erro ao transferir estoque entre obras:', error);
      res.redirect(returnTo + sep + 'erro=' + encodeURIComponent(error.message));
    }
  }
}

module.exports = ObraController;
