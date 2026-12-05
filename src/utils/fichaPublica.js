const crypto = require('crypto');

function getFichaSecret() {
  return (
    process.env.FICHA_PUBLICA_SECRET ||
    process.env.SESSION_SECRET ||
    'jps_almoxarifado_session_secret_2026_v1_chavesegura'
  );
}

/**
 * Gera assinatura HMAC-SHA256 determinística e impossível de adivinhar para a ficha pública
 * Formato do token: "<colaboradorId>-<24 hex chars>"
 */
function gerarTokenFicha(colaboradorId) {
  const idNum = parseInt(colaboradorId, 10);
  if (!idNum || idNum <= 0) return '';
  const sig = crypto
    .createHmac('sha256', getFichaSecret())
    .update(`ficha_publica_v1:${idNum}`)
    .digest('hex')
    .slice(0, 24);
  return `${idNum}-${sig}`;
}

/**
 * Valida token da URL pública `/minha-ficha/:token` com comparação em tempo constante.
 * Retorna o ID numérico do colaborador ou null se inválido.
 */
function validarTokenFicha(token) {
  if (!token || typeof token !== 'string') return null;
  const match = token.trim().match(/^(\d+)-([a-f0-9]{24})$/i);
  if (!match) return null;

  const idNum = parseInt(match[1], 10);
  if (!idNum || idNum <= 0) return null;

  const expected = gerarTokenFicha(idNum);
  const actual = `${idNum}-${match[2].toLowerCase()}`;

  const bufA = Buffer.from(actual, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) return null;
  if (!crypto.timingSafeEqual(bufA, bufB)) return null;

  return idNum;
}

/**
 * Obtém a URL base pública do sistema (compatível com Vercel proxy e localhost)
 */
function getBaseUrl(req) {
  if (process.env.APP_URL && process.env.APP_URL.trim()) {
    return process.env.APP_URL.trim().replace(/\/+$/, '');
  }
  if (!req) return '';
  const protoRaw = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const proto = String(protoRaw).split(',')[0].trim();
  const hostRaw = req.headers['x-forwarded-host'] || req.get('host') || '';
  const host = String(hostRaw).split(',')[0].trim();
  if (!host) return '';
  return `${proto}://${host}`;
}

/**
 * Gera a URL completa da ficha externa do colaborador
 */
function gerarUrlFichaPublica(req, colaboradorId) {
  const token = gerarTokenFicha(colaboradorId);
  if (!token) return '';
  const base = getBaseUrl(req);
  return base ? `${base}/minha-ficha/${token}` : `/minha-ficha/${token}`;
}

/**
 * Normaliza telefone brasileiro para formato internacional do WhatsApp (wa.me/55DDDNÚMERO)
 * Retorna string vazia se não houver número válido (permitindo abrir wa.me/?text=... para escolher contato)
 */
function normalizarTelefoneWhatsApp(telefone) {
  if (!telefone) return '';
  let digits = String(telefone).replace(/\D/g, '');
  // Remove zeros iniciais de operadora/DDD (ex: 065...)
  digits = digits.replace(/^0+/, '');

  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return digits;
  }
  if (digits.length >= 12 && digits.length <= 15) {
    return digits;
  }
  return '';
}

/**
 * Monta link `https://wa.me/...` pronto para abertura em 1 clique (Web ou App)
 */
function montarLinkWhatsApp(telefone, mensagem) {
  const num = normalizarTelefoneWhatsApp(telefone);
  const texto = encodeURIComponent(String(mensagem || '').trim());
  return num ? `https://wa.me/${num}?text=${texto}` : `https://wa.me/?text=${texto}`;
}

function formatarDataHoraWhatsApp(dateStr) {
  if (!dateStr) {
    dateStr = new Date().toISOString();
  }
  const str = String(dateStr).trim();
  if (!str.includes('T') && !str.includes('Z') && !str.includes('+') && str.length >= 16) {
    return `${str.substring(8, 10)}/${str.substring(5, 7)}/${str.substring(0, 4)} ${str.substring(11, 16)}`;
  }
  const d = new Date(str);
  if (isNaN(d.getTime())) return str;
  const tz = process.env.APP_TIMEZONE || 'America/Cuiaba';
  try {
    return (
      d.toLocaleDateString('pt-BR', { timeZone: tz }) +
      ' ' +
      d.toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' })
    );
  } catch (_) {
    return (
      d.toLocaleDateString('pt-BR') +
      ' ' +
      d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    );
  }
}

function rotuloTipoOperacao(tipo) {
  switch (String(tipo || '').toUpperCase()) {
    case 'EMPRESTIMO':
      return 'Empréstimo de Ferramenta';
    case 'SAIDA':
      return 'Retirada / Saída';
    case 'DEVOLUCAO':
      return 'Devolução Confirmada';
    case 'TROCA':
      return 'Troca de Material / EPI';
    case 'ENTRADA':
      return 'Entrada / Retorno';
    default:
      return String(tipo || 'Movimentação');
  }
}

/**
 * Monta mensagem de comprovante de uma movimentação específica para enviar ao colaborador
 */
function montarMensagemMovimentacao({
  colaboradorNome,
  movimentacao,
  totalEmAberto = null,
  urlFicha = ''
}) {
  const nome = String(colaboradorNome || movimentacao?.colaborador || 'Colaborador').trim();
  const tipoLabel = rotuloTipoOperacao(movimentacao?.tipo);
  const item = movimentacao?.produto_nome || 'Item do Almoxarifado';
  const sku = movimentacao?.produto_sku ? ` (${movimentacao.produto_sku})` : '';
  const qtd = movimentacao?.quantidade || 1;
  const un = movimentacao?.produto_unidade || 'UN';
  const dataHora = formatarDataHoraWhatsApp(movimentacao?.criado_em);
  const obra = movimentacao?.obra_nome || '';
  const motivo = movimentacao?.motivo ? String(movimentacao.motivo).replace(/\s*\[Offline[^\]]*\]/gi, '').trim() : '';
  const codMov = movimentacao?.id ? `MOV-${String(movimentacao.id).padStart(4, '0')}` : '';

  const linhas = [
    '*JPS Almoxarifado — Comprovante de Ficha*',
    '',
    `Olá, *${nome}*! Segue o registro lançado na sua ficha:`,
    '',
    `• *Operação:* ${tipoLabel}`,
    `• *Item:* ${item}${sku}`,
    `• *Quantidade:* ${qtd} ${un}`,
    `• *Data/Hora:* ${dataHora}`
  ];

  if (obra) linhas.push(`• *Obra:* ${obra}`);
  if (codMov) linhas.push(`• *Código:* ${codMov}`);
  if (motivo) linhas.push(`• *Obs.:* ${motivo}`);

  if (totalEmAberto !== null && totalEmAberto !== undefined) {
    const qtdAberto = Number(totalEmAberto) || 0;
    linhas.push('');
    linhas.push(
      qtdAberto > 0
        ? `📌 *Ferramentas em aberto na sua ficha:* ${qtdAberto} item(ns)`
        : '✅ *Ferramentas em aberto na sua ficha:* Nenhuma pendência'
    );
  }

  if (urlFicha) {
    linhas.push('');
    linhas.push('📋 *Acompanhe sua ficha completa online:*');
    linhas.push(urlFicha);
  }

  return linhas.join('\n');
}

/**
 * Monta mensagem com resumo geral da ficha + link de visualização externa
 */
function montarMensagemResumoFicha({
  colaborador,
  emprestimosAtivos = [],
  urlFicha = ''
}) {
  const nome = String(colaborador?.nome || 'Colaborador').trim();
  const ativos = Array.isArray(emprestimosAtivos) ? emprestimosAtivos : [];

  const linhas = [
    '*JPS Almoxarifado — Sua Ficha Digital*',
    '',
    `Olá, *${nome}*! Segue o resumo atualizado da sua ficha no almoxarifado:`
  ];

  if (ativos.length > 0) {
    linhas.push('');
    linhas.push(`📌 *Ferramentas / itens em aberto (${ativos.length}):*`);
    ativos.slice(0, 12).forEach((emp, i) => {
      const un = emp.produto_unidade || 'UN';
      linhas.push(`${i + 1}. ${emp.produto_nome} — ${emp.quantidade} ${un}`);
    });
    if (ativos.length > 12) {
      linhas.push(`... e mais ${ativos.length - 12} item(ns) na ficha online.`);
    }
  } else {
    linhas.push('');
    linhas.push('✅ *Situação regular:* nenhuma ferramenta emprestada em aberto no momento.');
  }

  if (urlFicha) {
    linhas.push('');
    linhas.push('📋 *Acesse seu extrato completo e atualizado:*');
    linhas.push(urlFicha);
  }

  return linhas.join('\n');
}

module.exports = {
  gerarTokenFicha,
  validarTokenFicha,
  getBaseUrl,
  gerarUrlFichaPublica,
  normalizarTelefoneWhatsApp,
  montarLinkWhatsApp,
  formatarDataHoraWhatsApp,
  rotuloTipoOperacao,
  montarMensagemMovimentacao,
  montarMensagemResumoFicha
};
