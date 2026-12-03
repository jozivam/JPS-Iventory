const ExcelJS = require('exceljs');

const BORDER_THIN = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
};

const BORDER_HEADER = {
  top: { style: 'thin', color: { argb: 'FF1E293B' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
  right: { style: 'thin', color: { argb: 'FF334155' } }
};

function aplicarBordaRange(ws, rowNum, colStart, colEnd, border = BORDER_THIN) {
  for (let c = colStart; c <= colEnd; c++) {
    ws.getRow(rowNum).getCell(c).border = border;
  }
}

function aplicarFillRange(ws, rowNum, colStart, colEnd, argb) {
  for (let c = colStart; c <= colEnd; c++) {
    ws.getRow(rowNum).getCell(c).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb }
    };
  }
}

function calcAlturaTexto(texto, larguraCol) {
  const len = String(texto || '').length;
  if (len <= larguraCol) return 21;
  const linhas = Math.ceil(len / Math.max(12, larguraCol - 2));
  return Math.min(64, Math.max(21, linhas * 15 + 6));
}

/**
 * Gera planilha corporativa estilizada (.xlsx) para Romaneio de Envio / Transferência em Lote
 */
async function gerarExcelRomaneio(trf, { statusLabel, condicaoLabels = {}, dataEnvioBR }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'JPS Almoxarifado';
  wb.created = new Date();

  const ws = wb.addWorksheet('Romaneio_Envio', {
    views: [{ state: 'frozen', ySplit: 10, showGridLines: true }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 }
    }
  });

  const itens = trf.itens || [];
  const jaConferido = Boolean(trf.estoque_destino_movimentado);

  // Calcula larguras ideais com base no conteúdo real para nada ficar cortado
  const maxDesc = Math.max(36, ...itens.map(it => String(it.descricao || '').length + 4));
  const maxObs = Math.max(24, ...itens.map(it => {
    const t = [it.observacao || '', it.observacao_recebimento ? `Conf.: ${it.observacao_recebimento}` : ''].filter(Boolean).join(' | ');
    return t.length + 4;
  }));
  const maxTag = Math.max(15, ...itens.map(it => String(it.tag_patrimonio || '').length + 3));

  ws.columns = [
    { key: 'idx', width: 6 },
    { key: 'sku', width: 16 },
    { key: 'desc', width: Math.min(54, maxDesc) },
    { key: 'tag', width: Math.min(24, maxTag) },
    { key: 'cond', width: 14 },
    { key: 'env', width: 12 },
    { key: 'rec', width: 12 },
    { key: 'un', width: 9 },
    { key: 'obs', width: Math.min(42, maxObs) }
  ];

  // 1. Banner Principal (A1:I1)
  ws.mergeCells('A1:I1');
  const r1 = ws.getRow(1);
  r1.height = 30;
  r1.getCell(1).value = 'ROMANEIO DE ENVIO / TRANSFERÊNCIA DE MATERIAIS';
  r1.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
  aplicarFillRange(ws, 1, 1, 9, 'FF0F766E');

  // 2. Subtítulo institucional (A2:I2)
  ws.mergeCells('A2:I2');
  const r2 = ws.getRow(2);
  r2.height = 19;
  r2.getCell(1).value = `JPS Almoxarifado  •  Guia Oficial de Remessa e Conferência de Carga  •  ${trf.numero}`;
  r2.getCell(1).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF115E59' } };
  r2.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
  aplicarFillRange(ws, 2, 1, 9, 'FFCCFBF1');
  aplicarBordaRange(ws, 2, 1, 9, { bottom: { style: 'thin', color: { argb: 'FF5EEAD4' } } });

  // 3. Espaçador
  ws.getRow(3).height = 8;

  // 4-7. Bloco de Informações Gerais da Remessa (4 linhas limpas, mescladas para não cortar texto)
  const transpTexto = [trf.motorista, trf.veiculo_placa].filter(Boolean).join(' • ') || '-';
  const nfStatusTexto = trf.nota_fiscal ? `NF: ${trf.nota_fiscal}  |  ${statusLabel}` : statusLabel;

  const infoLinhas = [
    ['Nº do Romaneio / Guia', trf.numero, 'Data do Envio', dataEnvioBR],
    ['Origem', trf.origem_exibicao || '-', 'Destino', trf.destino_nome || '-'],
    ['Responsável Envio', trf.responsavel_envio || '-', 'Recebedor / Destinatário', trf.conferido_por || trf.responsavel_recebimento || '-'],
    ['Motorista / Veículo', transpTexto, 'Nota Fiscal / Status', nfStatusTexto]
  ];

  infoLinhas.forEach((par, idx) => {
    const rowNum = 4 + idx;
    const row = ws.getRow(rowNum);
    row.height = 21;

    ws.mergeCells(rowNum, 1, rowNum, 2); // A:B rótulo 1
    ws.mergeCells(rowNum, 3, rowNum, 4); // C:D valor 1
    ws.mergeCells(rowNum, 5, rowNum, 6); // E:F rótulo 2
    ws.mergeCells(rowNum, 7, rowNum, 9); // G:I valor 2

    const cLab1 = row.getCell(1);
    const cVal1 = row.getCell(3);
    const cLab2 = row.getCell(5);
    const cVal2 = row.getCell(7);

    cLab1.value = par[0];
    cVal1.value = par[1];
    cLab2.value = par[2];
    cVal2.value = par[3];

    [cLab1, cLab2].forEach(c => {
      c.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
      c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    });
    [cVal1, cVal2].forEach(c => {
      c.font = {
        name: 'Calibri',
        size: 10,
        bold: idx === 0 || (idx === 1 && c === cVal2),
        color: { argb: idx === 0 && c === cVal1 ? 'FF0F766E' : 'FF0F172A' }
      };
      c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    });

    aplicarFillRange(ws, rowNum, 1, 2, 'FFF1F5F9');
    aplicarFillRange(ws, rowNum, 3, 4, 'FFFFFFFF');
    aplicarFillRange(ws, rowNum, 5, 6, 'FFF1F5F9');
    aplicarFillRange(ws, rowNum, 7, 9, 'FFFFFFFF');
    aplicarBordaRange(ws, rowNum, 1, 9, BORDER_THIN);
  });

  // 8. Espaçador
  ws.getRow(8).height = 10;

  // 9. Título da Tabela de Itens (A9:I9)
  ws.mergeCells('A9:I9');
  const r9 = ws.getRow(9);
  r9.height = 22;
  r9.getCell(1).value = `RELAÇÃO DE ITENS ENVIADOS (${itens.length} ITEM(NS))`;
  r9.getCell(1).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
  r9.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  aplicarFillRange(ws, 9, 1, 9, 'FFE2E8F0');
  aplicarBordaRange(ws, 9, 1, 9, BORDER_THIN);

  // 10. Cabeçalho da Tabela
  const r10 = ws.getRow(10);
  r10.height = 25;
  const headers = ['#', 'Código / SKU', 'Descrição do Material / Ferramenta', 'TAG / Patrimônio', 'Condição', 'Enviado', 'Recebido', 'Unid.', 'Observação / Conferência'];
  headers.forEach((h, i) => {
    const cell = r10.getCell(i + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: (i === 2 || i === 8) ? 'left' : 'center',
      indent: (i === 2 || i === 8) ? 1 : 0,
      wrapText: true
    };
  });
  aplicarFillRange(ws, 10, 1, 9, 'FF1E293B');
  aplicarBordaRange(ws, 10, 1, 9, BORDER_HEADER);

  // Filtro automático nas colunas de itens
  ws.autoFilter = {
    from: { row: 10, column: 1 },
    to: { row: 10, column: 9 }
  };

  // 11+. Linhas de Itens
  const firstItemRow = 11;
  itens.forEach((it, idx) => {
    const rowNum = firstItemRow + idx;
    const row = ws.getRow(rowNum);
    const qtdEnv = Number(it.quantidade || 0);
    const qtdRec = (it.quantidade_recebida !== null && it.quantidade_recebida !== undefined) ? Number(it.quantidade_recebida) : null;
    const divergente = jaConferido && qtdRec !== null && qtdRec !== qtdEnv;

    const obsTexto = [
      it.observacao || '',
      it.observacao_recebimento ? `Conf.: ${it.observacao_recebimento}` : ''
    ].filter(Boolean).join(' | ');

    row.getCell(1).value = idx + 1;
    row.getCell(2).value = it.codigo_item || '-';
    row.getCell(3).value = it.descricao || '';
    row.getCell(4).value = it.tag_patrimonio || '-';
    row.getCell(5).value = condicaoLabels[it.condicao] || it.condicao || 'Bom Estado';
    row.getCell(6).value = qtdEnv;
    row.getCell(7).value = qtdRec !== null ? qtdRec : '-';
    row.getCell(8).value = it.unidade || 'UN';
    row.getCell(9).value = obsTexto;

    const bgArgb = divergente ? 'FFFFF7ED' : (idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF');
    aplicarFillRange(ws, rowNum, 1, 9, bgArgb);
    aplicarBordaRange(ws, rowNum, 1, 9, BORDER_THIN);

    row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF64748B' } };

    row.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };

    row.getCell(3).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    row.getCell(3).font = { name: 'Calibri', size: 10, bold: false, color: { argb: 'FF0F172A' } };

    row.getCell(4).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(4).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };

    row.getCell(5).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(5).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF334155' } };

    row.getCell(6).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(6).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F766E' } };
    row.getCell(6).numFmt = '#,##0';

    row.getCell(7).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(7).font = {
      name: 'Calibri',
      size: 10,
      bold: qtdRec !== null,
      color: { argb: divergente ? 'FFC2410C' : (qtdRec !== null ? 'FF047857' : 'FF94A3B8') }
    };
    if (qtdRec !== null) row.getCell(7).numFmt = '#,##0';

    row.getCell(8).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(8).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF475569' } };

    row.getCell(9).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    row.getCell(9).font = { name: 'Calibri', size: 9.5, color: { argb: divergente ? 'FFC2410C' : 'FF475569' } };

    const hDesc = calcAlturaTexto(it.descricao, ws.columns[2].width);
    const hObs = calcAlturaTexto(obsTexto, ws.columns[8].width);
    row.height = Math.max(hDesc, hObs);
  });

  const lastItemRow = firstItemRow + Math.max(itens.length, 1) - 1;

  // Linha de Totais com Fórmula Real do Excel (=SUM)
  const totalRowNum = firstItemRow + itens.length;
  const rTot = ws.getRow(totalRowNum);
  rTot.height = 24;
  ws.mergeCells(totalRowNum, 1, totalRowNum, 5);
  rTot.getCell(1).value = `TOTAL DA REMESSA: ${itens.length} ITEM(NS) LISTADO(S)`;
  rTot.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
  rTot.getCell(1).alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };

  rTot.getCell(6).value = itens.length > 0 ? { formula: `SUM(F${firstItemRow}:F${lastItemRow})`, result: trf.total_unidades } : 0;
  rTot.getCell(6).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F766E' } };
  rTot.getCell(6).alignment = { vertical: 'middle', horizontal: 'center' };
  rTot.getCell(6).numFmt = '#,##0';

  if (jaConferido && itens.length > 0) {
    rTot.getCell(7).value = { formula: `SUM(G${firstItemRow}:G${lastItemRow})`, result: trf.total_unidades_recebidas };
    rTot.getCell(7).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: trf.total_unidades_recebidas !== trf.total_unidades ? 'FFC2410C' : 'FF047857' } };
    rTot.getCell(7).numFmt = '#,##0';
  } else {
    rTot.getCell(7).value = '-';
    rTot.getCell(7).font = { name: 'Calibri', size: 10, color: { argb: 'FF94A3B8' } };
  }
  rTot.getCell(7).alignment = { vertical: 'middle', horizontal: 'center' };

  rTot.getCell(8).value = 'UN';
  rTot.getCell(8).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF475569' } };
  rTot.getCell(8).alignment = { vertical: 'middle', horizontal: 'center' };

  aplicarFillRange(ws, totalRowNum, 1, 9, 'FFF0FDFA');
  aplicarBordaRange(ws, totalRowNum, 1, 9, {
    top: { style: 'medium', color: { argb: 'FF0F766E' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'medium', color: { argb: 'FF0F766E' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
  });

  let nextRow = totalRowNum + 2;

  // Bloco de Observações / Conferência (se existir)
  if (trf.observacoes || trf.observacao_recebimento || jaConferido) {
    ws.mergeCells(nextRow, 1, nextRow, 9);
    const rObs = ws.getRow(nextRow);
    const partes = [];
    if (trf.observacoes) partes.push(`Observações da Remessa: ${trf.observacoes}`);
    if (jaConferido) partes.push(`Conferência (${statusLabel}) por ${trf.conferido_por || trf.responsavel_recebimento || '-'}${trf.observacao_recebimento ? ': ' + trf.observacao_recebimento : ''}`);
    const txtObs = partes.join('  |  ');
    rObs.getCell(1).value = txtObs;
    rObs.getCell(1).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF334155' } };
    rObs.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    rObs.height = Math.max(24, calcAlturaTexto(txtObs, 120));
    aplicarFillRange(ws, nextRow, 1, 9, trf.status === 'RECEBIDO_COM_DIVERGENCIA' ? 'FFFFF7ED' : 'FFF8FAFC');
    aplicarBordaRange(ws, nextRow, 1, 9, BORDER_THIN);
    nextRow += 2;
  }

  // Bloco de Assinaturas (pronto para imprimir!)
  ws.getRow(nextRow).height = 24;
  nextRow++;

  ws.mergeCells(nextRow, 1, nextRow, 3);
  ws.mergeCells(nextRow, 4, nextRow, 6);
  ws.mergeCells(nextRow, 7, nextRow, 9);
  const rSig = ws.getRow(nextRow);
  rSig.height = 30;
  rSig.getCell(1).value = `${trf.responsavel_envio || 'Expedição / Remetente'}\nExpedição / Remetente`;
  rSig.getCell(4).value = `${trf.motorista || 'Motorista / Transportador'}\n${trf.veiculo_placa ? 'Veículo: ' + trf.veiculo_placa : 'Transporte / Retirada'}`;
  rSig.getCell(7).value = `${trf.conferido_por || trf.responsavel_recebimento || 'Recebimento / Conferência'}\nDestino: ${trf.destino_nome || '-'}  •  Data: ___/___/_____`;

  [1, 4, 7].forEach(c => {
    const cell = rSig.getCell(c);
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF334155' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  for (let c = 1; c <= 9; c++) {
    rSig.getCell(c).border = { top: { style: 'thin', color: { argb: 'FF475569' } } };
  }

  // Repetir cabeçalho ao imprimir várias páginas
  ws.pageSetup.printTitlesRow = '1:10';

  return await wb.xlsx.writeBuffer();
}

/**
 * Gera planilha corporativa estilizada (.xlsx) para Formulário de Requisição de Materiais / Compra
 */
async function gerarExcelRequisicaoCompra(requisicao, { statusLabel, prioridadeLabel, dataSolicitacaoBR }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'JPS Almoxarifado';
  wb.created = new Date();

  const ws = wb.addWorksheet('Requisicao_Compra', {
    views: [{ state: 'frozen', ySplit: 10, showGridLines: true }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 }
    }
  });

  const itens = requisicao.itens || [];
  const maxDesc = Math.max(38, ...itens.map(it => String(it.descricao || '').length + 4));
  const maxJust = Math.max(26, ...itens.map(it => String(it.justificativa || '').length + 4));

  ws.columns = [
    { key: 'idx', width: 6 },
    { key: 'cod', width: 15 },
    { key: 'desc', width: Math.min(54, maxDesc) },
    { key: 'un', width: 10 },
    { key: 'sol', width: 13 },
    { key: 'est', width: 13 },
    { key: 'just', width: Math.min(42, maxJust) }
  ];

  // Banner Principal (A1:G1)
  ws.mergeCells('A1:G1');
  const r1 = ws.getRow(1);
  r1.height = 30;
  r1.getCell(1).value = 'FORMULÁRIO DE REQUISIÇÃO DE MATERIAIS';
  r1.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
  aplicarFillRange(ws, 1, 1, 7, 'FF3730A3');

  // Subtítulo (A2:G2)
  ws.mergeCells('A2:G2');
  const r2 = ws.getRow(2);
  r2.height = 19;
  r2.getCell(1).value = `JPS Almoxarifado  •  Solicitação de Compra e Reposição  •  ${requisicao.numero}`;
  r2.getCell(1).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF3730A3' } };
  r2.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
  aplicarFillRange(ws, 2, 1, 7, 'FFEEF2FF');
  aplicarBordaRange(ws, 2, 1, 7, { bottom: { style: 'thin', color: { argb: 'FFC7D2FE' } } });

  ws.getRow(3).height = 8;

  // Informações Gerais da Solicitação (linhas 4 a 7)
  const infoLinhas = [
    ['Número da Requisição', requisicao.numero, 'Data da Solicitação', dataSolicitacaoBR],
    ['Solicitante', requisicao.solicitante || '-', 'Setor / Departamento', requisicao.setor || 'Campo / Obra'],
    ['Centro de Custo / Obra', requisicao.centro_custo || requisicao.obra_nome || '-', 'Prioridade', prioridadeLabel],
    ['Nº Pedido / RM (ERP)', requisicao.numero_pedido_erp || '-', 'Status / Fornecedor', requisicao.fornecedor ? `${statusLabel} • ${requisicao.fornecedor}` : statusLabel]
  ];

  infoLinhas.forEach((par, idx) => {
    const rowNum = 4 + idx;
    const row = ws.getRow(rowNum);
    row.height = 21;

    ws.mergeCells(rowNum, 1, rowNum, 2);
    ws.mergeCells(rowNum, 4, rowNum, 5);
    ws.mergeCells(rowNum, 6, rowNum, 7);

    const cLab1 = row.getCell(1);
    const cVal1 = row.getCell(3);
    const cLab2 = row.getCell(4);
    const cVal2 = row.getCell(6);

    cLab1.value = par[0];
    cVal1.value = par[1];
    cLab2.value = par[2];
    cVal2.value = par[3];

    [cLab1, cLab2].forEach(c => {
      c.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
      c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    });
    [cVal1, cVal2].forEach(c => {
      c.font = {
        name: 'Calibri',
        size: 10,
        bold: idx === 0,
        color: { argb: idx === 0 && c === cVal1 ? 'FF3730A3' : 'FF0F172A' }
      };
      c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    });

    aplicarFillRange(ws, rowNum, 1, 2, 'FFF1F5F9');
    aplicarFillRange(ws, rowNum, 3, 3, 'FFFFFFFF');
    aplicarFillRange(ws, rowNum, 4, 5, 'FFF1F5F9');
    aplicarFillRange(ws, rowNum, 6, 7, 'FFFFFFFF');
    aplicarBordaRange(ws, rowNum, 1, 7, BORDER_THIN);
  });

  ws.getRow(8).height = 10;

  ws.mergeCells('A9:G9');
  const r9 = ws.getRow(9);
  r9.height = 22;
  r9.getCell(1).value = `ITENS REQUISITADOS (${itens.length} ITEM(NS))`;
  r9.getCell(1).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
  r9.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  aplicarFillRange(ws, 9, 1, 7, 'FFE2E8F0');
  aplicarBordaRange(ws, 9, 1, 7, BORDER_THIN);

  const r10 = ws.getRow(10);
  r10.height = 25;
  const headers = ['#', 'Item / Código', 'Descrição do Produto / Material', 'Unid.', 'Solicitado', 'Em Estoque', 'Justificativa / Aplicação'];
  headers.forEach((h, i) => {
    const cell = r10.getCell(i + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: (i === 2 || i === 6) ? 'left' : 'center',
      indent: (i === 2 || i === 6) ? 1 : 0,
      wrapText: true
    };
  });
  aplicarFillRange(ws, 10, 1, 7, 'FF1E293B');
  aplicarBordaRange(ws, 10, 1, 7, BORDER_HEADER);

  ws.autoFilter = {
    from: { row: 10, column: 1 },
    to: { row: 10, column: 7 }
  };

  const firstItemRow = 11;
  itens.forEach((it, idx) => {
    const rowNum = firstItemRow + idx;
    const row = ws.getRow(rowNum);
    const qtdSol = Number(it.quantidade_solicitada || 0);
    const qtdEst = Number(it.quantidade_estoque || 0);

    row.getCell(1).value = idx + 1;
    row.getCell(2).value = it.codigo_item || '-';
    row.getCell(3).value = it.descricao || '';
    row.getCell(4).value = it.unidade || 'UN';
    row.getCell(5).value = qtdSol;
    row.getCell(6).value = qtdEst;
    row.getCell(7).value = it.justificativa || '';

    aplicarFillRange(ws, rowNum, 1, 7, idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF');
    aplicarBordaRange(ws, rowNum, 1, 7, BORDER_THIN);

    row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF64748B' } };
    row.getCell(2).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
    row.getCell(3).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    row.getCell(3).font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
    row.getCell(4).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(4).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF475569' } };
    row.getCell(5).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(5).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF3730A3' } };
    row.getCell(5).numFmt = '#,##0';
    row.getCell(6).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(6).font = { name: 'Calibri', size: 10, bold: qtdEst === 0, color: { argb: qtdEst === 0 ? 'FFB91C1C' : 'FF334155' } };
    row.getCell(6).numFmt = '#,##0';
    row.getCell(7).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    row.getCell(7).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };

    row.height = Math.max(
      calcAlturaTexto(it.descricao, ws.columns[2].width),
      calcAlturaTexto(it.justificativa, ws.columns[6].width)
    );
  });

  const lastItemRow = firstItemRow + Math.max(itens.length, 1) - 1;
  const totalRowNum = firstItemRow + itens.length;
  const rTot = ws.getRow(totalRowNum);
  rTot.height = 24;
  ws.mergeCells(totalRowNum, 1, totalRowNum, 4);
  rTot.getCell(1).value = `TOTAL REQUISITADO: ${itens.length} ITEM(NS)`;
  rTot.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
  rTot.getCell(1).alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };

  rTot.getCell(5).value = itens.length > 0 ? { formula: `SUM(E${firstItemRow}:E${lastItemRow})`, result: requisicao.total_unidades } : 0;
  rTot.getCell(5).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF3730A3' } };
  rTot.getCell(5).alignment = { vertical: 'middle', horizontal: 'center' };
  rTot.getCell(5).numFmt = '#,##0';

  aplicarFillRange(ws, totalRowNum, 1, 7, 'FFEEF2FF');
  aplicarBordaRange(ws, totalRowNum, 1, 7, {
    top: { style: 'medium', color: { argb: 'FF3730A3' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'medium', color: { argb: 'FF3730A3' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
  });

  let nextRow = totalRowNum + 2;
  if (requisicao.observacoes) {
    ws.mergeCells(nextRow, 1, nextRow, 7);
    const rObs = ws.getRow(nextRow);
    rObs.getCell(1).value = `Observações Gerais: ${requisicao.observacoes}`;
    rObs.getCell(1).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF334155' } };
    rObs.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    rObs.height = Math.max(24, calcAlturaTexto(requisicao.observacoes, 110));
    aplicarFillRange(ws, nextRow, 1, 7, 'FFF8FAFC');
    aplicarBordaRange(ws, nextRow, 1, 7, BORDER_THIN);
    nextRow += 2;
  }

  ws.getRow(nextRow).height = 24;
  nextRow++;
  ws.mergeCells(nextRow, 1, nextRow, 2);
  ws.mergeCells(nextRow, 3, nextRow, 5);
  ws.mergeCells(nextRow, 6, nextRow, 7);
  const rSig = ws.getRow(nextRow);
  rSig.height = 30;
  rSig.getCell(1).value = `${requisicao.solicitante || 'Solicitante'}\nSolicitante`;
  rSig.getCell(3).value = `Aprovação / Gerência\nResponsável pela Obra`;
  rSig.getCell(6).value = `Setor de Compras\nConfirmação de Pedido`;
  [1, 3, 6].forEach(c => {
    const cell = rSig.getCell(c);
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF334155' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  for (let c = 1; c <= 7; c++) {
    rSig.getCell(c).border = { top: { style: 'thin', color: { argb: 'FF475569' } } };
  }

  ws.pageSetup.printTitlesRow = '1:10';
  return await wb.xlsx.writeBuffer();
}

module.exports = {
  gerarExcelRomaneio,
  gerarExcelRequisicaoCompra
};
