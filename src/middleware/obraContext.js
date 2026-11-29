const Obra = require('../models/Obra');

const COOKIE_CTX_NAME = 'jps_obra_ctx';

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch (_) {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function definirCookieContexto(req, res, { obra_id, almoxarifado_id }) {
  const valor = JSON.stringify({
    obra_id: obra_id ? Number(obra_id) : null,
    almoxarifado_id: almoxarifado_id ? Number(almoxarifado_id) : null
  });
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https' || !!process.env.VERCEL;
  const parts = [
    `${COOKIE_CTX_NAME}=${encodeURIComponent(valor)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${60 * 60 * 24 * 30}`
  ];
  if (isSecure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

/**
 * Middleware global que resolve a Obra e o Almoxarifado ativos do usuário:
 * - ADMIN (ADM Geral): pode alternar entre "Todas as Obras (Visão Geral)", uma Obra específica ou um Almoxarifado específico.
 * - Demais usuários (ALMOXARIFE, OPERADOR_FICHAS, VISUALIZADOR): ficam restritos à sua obra vinculada
 *   (e ao seu almoxarifado se houver vínculo fixo, ou podem alternar entre os almoxarifados da sua obra).
 */
async function carregarContextoObra(req, res, next) {
  req.contextoObra = {
    modoGlobal: true,
    obraId: null,
    almoxarifadoId: null,
    obraAtual: null,
    almoxarifadoAtual: null,
    obras: [],
    obrasAcessiveis: [],
    almoxarifadosDisponiveis: [],
    podeTrocarObra: false,
    podeTrocarAlmox: false,
    labelAtivo: 'Todas as Obras (Geral)',
    padraoObraId: 1,
    padraoAlmoxId: 1
  };
  res.locals.contextoObra = req.contextoObra;

  if (!req.user || req.path.startsWith('/css') || req.path.startsWith('/js') || req.path.startsWith('/icons') || req.path.endsWith('.ico')) {
    return next();
  }

  try {
    const obrasAtivas = await Obra.listarComAlmoxarifados({ incluirInativas: false });
    const primeiraObra = obrasAtivas[0] || null;
    const primeiroAlmox = primeiraObra && primeiraObra.almoxarifados && primeiraObra.almoxarifados[0]
      ? primeiraObra.almoxarifados[0]
      : null;

    const padraoObraId = primeiraObra ? Number(primeiraObra.id) : 1;
    const padraoAlmoxId = primeiroAlmox ? Number(primeiroAlmox.id) : 1;

    const isAdmin = req.user.nivel_acesso === 'ADMIN';

    // Lê seleção salva em cookie
    let cookieObraId = null;
    let cookieAlmoxId = null;
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_CTX_NAME]) {
      try {
        const parsed = JSON.parse(cookies[COOKIE_CTX_NAME]);
        cookieObraId = parsed.obra_id ? Number(parsed.obra_id) : null;
        cookieAlmoxId = parsed.almoxarifado_id ? Number(parsed.almoxarifado_id) : null;
      } catch (_) {}
    }

    let obraId = null;
    let almoxarifadoId = null;
    let obrasAcessiveis = obrasAtivas;

    if (isAdmin) {
      // ADM Geral: default = Todas as Obras (null/null) ou seleção do cookie se válida
      if (cookieAlmoxId) {
        const obraDoAlmox = obrasAtivas.find(o => (o.almoxarifados || []).some(a => Number(a.id) === cookieAlmoxId));
        if (obraDoAlmox) {
          obraId = Number(obraDoAlmox.id);
          almoxarifadoId = cookieAlmoxId;
        }
      } else if (cookieObraId) {
        const obraEncontrada = obrasAtivas.find(o => Number(o.id) === cookieObraId);
        if (obraEncontrada) {
          obraId = Number(obraEncontrada.id);
          almoxarifadoId = null;
        }
      }
    } else {
      // Usuário de obra: fica vinculado à sua obra (ou à obra padrão se ainda não tiver obra definida)
      const userObraId = req.user.obra_id ? Number(req.user.obra_id) : padraoObraId;
      const obraDoUsuario = obrasAtivas.find(o => Number(o.id) === userObraId) || primeiraObra;
      obrasAcessiveis = obraDoUsuario ? [obraDoUsuario] : obrasAtivas;
      obraId = obraDoUsuario ? Number(obraDoUsuario.id) : padraoObraId;

      if (req.user.almoxarifado_id) {
        // Usuário travado em um almoxarifado específico da obra
        const almoxFixo = (obraDoUsuario?.almoxarifados || []).find(a => Number(a.id) === Number(req.user.almoxarifado_id));
        almoxarifadoId = almoxFixo ? Number(almoxFixo.id) : (obraDoUsuario?.almoxarifados?.[0]?.id || padraoAlmoxId);
      } else {
        // Usuário com acesso a todos os almoxarifados da sua obra: pode alternar entre eles via cookie
        if (cookieAlmoxId && (obraDoUsuario?.almoxarifados || []).some(a => Number(a.id) === cookieAlmoxId)) {
          almoxarifadoId = cookieAlmoxId;
        } else {
          almoxarifadoId = null; // Todos os almoxarifados da obra dele
        }
      }
    }

    const obraAtual = obraId ? (obrasAtivas.find(o => Number(o.id) === obraId) || null) : null;
    const almoxarifadoAtual = (obraAtual && almoxarifadoId)
      ? ((obraAtual.almoxarifados || []).find(a => Number(a.id) === almoxarifadoId) || null)
      : null;

    const almoxarifadosDisponiveis = [];
    for (const o of obrasAcessiveis) {
      for (const a of (o.almoxarifados || [])) {
        almoxarifadosDisponiveis.push({
          ...a,
          obra_nome: o.nome,
          obra_codigo: o.codigo
        });
      }
    }

    const modoGlobal = isAdmin && !obraId && !almoxarifadoId;

    let labelAtivo = 'Todas as Obras (Geral)';
    if (obraAtual && almoxarifadoAtual) {
      labelAtivo = `${obraAtual.nome} › ${almoxarifadoAtual.nome}`;
    } else if (obraAtual) {
      labelAtivo = (obraAtual.almoxarifados && obraAtual.almoxarifados.length > 1)
        ? `${obraAtual.nome} (Todos os Almox.)`
        : obraAtual.nome;
    }

    req.contextoObra = {
      modoGlobal,
      isAdmin,
      obraId,
      almoxarifadoId,
      obraAtual,
      almoxarifadoAtual,
      obras: obrasAtivas,
      obrasAcessiveis,
      almoxarifadosDisponiveis,
      podeTrocarObra: isAdmin,
      podeTrocarAlmox: isAdmin || (!req.user.almoxarifado_id && (obraAtual?.almoxarifados?.length || 0) > 1),
      labelAtivo,
      padraoObraId,
      padraoAlmoxId,
      // Almoxarifado efetivo para novos cadastros/lançamentos caso o usuário esteja em Visão Geral
      almoxarifadoDestinoPadraoId: almoxarifadoId || (obraAtual?.almoxarifados?.[0]?.id ? Number(obraAtual.almoxarifados[0].id) : padraoAlmoxId),
      obraDestinoPadraoId: obraId || padraoObraId
    };
    res.locals.contextoObra = req.contextoObra;
  } catch (err) {
    console.error('Erro ao carregar contexto de obra:', err.message);
  }

  return next();
}

/**
 * Helper: retorna objeto de escopo { obra_id, almoxarifado_id } para passar aos Models
 */
function getEscopoObra(req) {
  const ctx = req && req.contextoObra ? req.contextoObra : {};
  return {
    obra_id: ctx.obraId || null,
    almoxarifado_id: ctx.almoxarifadoId || null
  };
}

module.exports = {
  carregarContextoObra,
  definirCookieContexto,
  getEscopoObra
};
