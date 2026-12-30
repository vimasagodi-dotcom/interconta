import XLSX from "xlsx-js-style";
import { GlobalReconciliationSummary, InvoiceItem } from "./reconciliation";
import { parsePortugueseAmount, parsePortugueseDate } from "./excelParser";

/**
 * Converte data ISO YYYY-MM-DD para número de série do Excel
 */
export function dateToExcelSerial(dateStr: string): number | null {
  if (!dateStr) return null;
  const parts = dateStr.split("-");
  if (parts.length !== 3) return null;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return null;
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000) + 25569;
}

/**
 * Guarda e descarrega um livro Excel (.xlsx) de forma robusta e 100% compatível
 * com todos os navegadores (Chrome, Edge, Firefox, Safari), garantindo que
 * o nome do ficheiro e a extensão .xlsx são rigorosamente respeitados e nunca perdidos nem substituídos por UUIDs.
 */
export function saveWorkbook(wb: any, rawFileName: string): void {
  // Garantir extensão .xlsx e limpar caracteres inválidos no nome
  let cleanName = (rawFileName || "export.xlsx").trim();
  if (!cleanName.toLowerCase().endsWith(".xlsx")) {
    cleanName += ".xlsx";
  }
  // Sanitizar caracteres inválidos para nomes de ficheiros no Windows e browsers
  cleanName = cleanName.replace(/[\\/:*?"<>|]/g, "_");

  // Se estiver a correr em ambiente Node / JSDOM (ex: testes automatizados vitest)
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof window.URL?.createObjectURL !== "function"
  ) {
    XLSX.writeFile(wb, cleanName);
    return;
  }

  try {
    // Gerar o buffer binário do Excel (array de bytes uint8)
    const excelBuffer = XLSX.write(wb, { bookType: "xlsx", type: "array" });

    // Criar Blob com o MIME type oficial de folhas de cálculo Excel (.xlsx)
    const blob = new Blob([excelBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    // Suporte a navegadores legados (msSaveOrOpenBlob)
    if (typeof (window.navigator as any)?.msSaveOrOpenBlob === "function") {
      (window.navigator as any).msSaveOrOpenBlob(blob, cleanName);
      return;
    }

    // Criar URL do Blob
    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.style.display = "none";
    link.href = blobUrl;
    link.setAttribute("download", cleanName);
    link.download = cleanName;

    document.body.appendChild(link);
    link.click();

    // IMPORTANTE: NÃO remover o link imediatamente no mesmo tick!
    // O Chromium / Chrome ignora o atributo download e guarda como UUID se o nó for removido
    // do DOM antes de o gestor de downloads do browser processar o evento.
    setTimeout(() => {
      try {
        if (link.parentNode) {
          link.parentNode.removeChild(link);
        }
        window.URL.revokeObjectURL(blobUrl);
      } catch {
        // Ignorar
      }
    }, 2000);
  } catch (err) {
    console.error("Falha ao descarregar via Blob, a tentar fallback XLSX.writeFile:", err);
    XLSX.writeFile(wb, cleanName);
  }
}

/**
 * Exporta o ficheiro Excel ORIGINAL (ex: exportado do e-Fatura da AT)
 * preservando exatamente todas as colunas, cabeçalhos e valores originais,
 * - Folha 1: Ficheiro original com todas as linhas reconciliadas PINTADAS A VERDE (#C6EFCE)
 *            com datas formatadas como DD/MM/AAAA e valores em Euros (€)
 * - Folha 2: "Não no e-Fatura (Contab)" com todas as faturas que foram lançadas na
 *            contabilidade (PDF) mas NÃO existem no e-Fatura, incluindo o Nº Interno,
 *            datas formatadas e valores em Euros (€).
 */
export async function exportOriginalExcelHighlighted(
  originalFile: File,
  summary: GlobalReconciliationSummary,
  outputFileName?: string
): Promise<{
  reconciledCount: number;
  totalCount: number;
  unreconciledPdfCount: number;
  unreconciledPdfAmount: number;
}> {
  const rawBuffer = await originalFile.arrayBuffer();
  const buffer = new Uint8Array(rawBuffer);
  const wb = XLSX.read(buffer, { type: "array", cellDates: false, raw: true });

  if (!wb.SheetNames.length) {
    throw new Error("O ficheiro original não contém folhas de cálculo.");
  }

  // =========================================================================
  // FOLHA 1: e-Fatura Original com Linhas Reconciliadas Pintadas a Verde
  // =========================================================================
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const range = XLSX.utils.decode_range(ws["!ref"] || "A1:A1");

  // Identificar todas as linhas originais do Excel que foram reconciliadas
  const reconciledRowIndices = new Set<number>();
  let totalExcelInvoices = 0;

  for (const s of summary.suppliers) {
    for (const inv of s.allExcelInvoices) {
      totalExcelInvoices++;
      if (typeof inv.excelRowIndex === "number" && inv.isReconciled) {
        reconciledRowIndices.add(inv.excelRowIndex);
      }
    }
  }

  // Estilo verde oficial do Excel para itens reconciliados
  const greenStyle = {
    fill: {
      patternType: "solid",
      fgColor: { rgb: "C6EFCE" }, // Fundo verde suave (Excel default)
    },
    font: {
      color: { rgb: "006100" }, // Texto verde escuro de alto contraste
    },
  };

  // Estilo amarelo suave oficial do Excel para itens a confirmar / valores iguais
  const yellowStyle = {
    fill: {
      patternType: "solid",
      fgColor: { rgb: "FFF2CC" }, // Fundo amarelo suave (Excel warning/verify)
    },
    font: {
      color: { rgb: "7F6000" }, // Texto dourado/castanho de alto contraste
      bold: true,
    },
  };

  const headerRow = range.s.r;
  const firstDataRow = headerRow + 1;
  const totalRowsInSheet = range.e.r - firstDataRow + 1;

  // Se o ficheiro do e-Fatura trouxer "NIF Emitente" e "Nome Emitente" em duas colunas separadas (ex: cols B e C),
  // unir ambas numa única coluna "Emitente" ("NIF - Nome") e deslocar as colunas seguintes para a esquerda.
  let nifEmitenteCol = -1;
  let nomeEmitenteCol = -1;

  for (let c = range.s.c; c <= range.e.c; c++) {
    const headerAddr = XLSX.utils.encode_cell({ r: headerRow, c });
    const h = String(ws[headerAddr]?.v || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (h.includes("comunicacao")) continue;

    if (
      nifEmitenteCol === -1 &&
      (h === "nif" || h === "nif emitente" || h === "nif fornecedor" || h === "contribuinte" || (h.includes("nif") && (h.includes("emitente") || h.includes("fornecedor"))))
    ) {
      nifEmitenteCol = c;
    } else if (
      nomeEmitenteCol === -1 &&
      (h === "nome emitente" || h === "nome fornecedor" || h === "nome" || (h.includes("nome") && (h.includes("emitente") || h.includes("fornecedor"))))
    ) {
      nomeEmitenteCol = c;
    }
  }

  // Helper para remover uma coluna da Folha 1 e deslocar as colunas à direita para a esquerda
  const removeSheetColumn = (removeCol: number) => {
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = removeCol; c < range.e.c; c++) {
        const dstAddr = XLSX.utils.encode_cell({ r, c });
        const srcAddr = XLSX.utils.encode_cell({ r, c: c + 1 });
        if (ws[srcAddr] !== undefined) {
          ws[dstAddr] = ws[srcAddr];
        } else {
          delete ws[dstAddr];
        }
      }
      delete ws[XLSX.utils.encode_cell({ r, c: range.e.c })];
    }

    range.e.c -= 1;
    ws["!ref"] = XLSX.utils.encode_range(range);

    if (Array.isArray(ws["!cols"]) && ws["!cols"].length > removeCol) {
      ws["!cols"].splice(removeCol, 1);
    }
    if (ws["!autofilter"]?.ref) {
      ws["!autofilter"].ref = ws["!ref"];
    }
  };

  if (nifEmitenteCol !== -1 && nomeEmitenteCol !== -1 && nifEmitenteCol !== nomeEmitenteCol) {
    const keepCol = Math.min(nifEmitenteCol, nomeEmitenteCol);
    const removeCol = Math.max(nifEmitenteCol, nomeEmitenteCol);

    ws[XLSX.utils.encode_cell({ r: headerRow, c: keepCol })] = { t: "s", v: "Emitente" };

    for (let r = firstDataRow; r <= range.e.r; r++) {
      const nifCell = ws[XLSX.utils.encode_cell({ r, c: nifEmitenteCol })];
      const nomeCell = ws[XLSX.utils.encode_cell({ r, c: nomeEmitenteCol })];
      const nifStr = String(nifCell?.v ?? "").trim();
      const nomeStr = String(nomeCell?.v ?? "").trim();
      const combined = nifStr && nomeStr ? `${nifStr} - ${nomeStr}` : nifStr || nomeStr;
      ws[XLSX.utils.encode_cell({ r, c: keepCol })] = { t: "s", v: combined };
    }

    removeSheetColumn(removeCol);
  }

  // Remover coluna isolada "ATCUD" (não afeta cabeçalhos combinados como "Nº Fatura / ATCUD")
  for (let c = range.e.c; c >= range.s.c; c--) {
    const headerAddr = XLSX.utils.encode_cell({ r: headerRow, c });
    const h = String(ws[headerAddr]?.v || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (h === "atcud") {
      removeSheetColumn(c);
    }
  }

  // Deteção de colunas de Data e de Valores Monetários na Folha 1
  const dateColIndices = new Set<number>();
  const currencyColIndices = new Set<number>();

  for (let c = range.s.c; c <= range.e.c; c++) {
    const headerAddr = XLSX.utils.encode_cell({ r: headerRow, c });
    const headerVal = String(ws[headerAddr]?.v || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    if (headerVal.includes("data") || headerVal.includes("emissao") || headerVal.includes("date")) {
      dateColIndices.add(c);
    }
    if (
      headerVal.includes("total") ||
      headerVal.includes("iva") ||
      headerVal.includes("base") ||
      headerVal.includes("valor") ||
      headerVal.includes("montante") ||
      headerVal.includes("liquido") ||
      headerVal.includes("incidencia")
    ) {
      currencyColIndices.add(c);
    }
  }

  // Formatar todas as linhas de dados da Folha 1: datas como 'dd/mm/yyyy' e valores com '€'
  for (let r = firstDataRow; r <= range.e.r; r++) {
    // Formatar datas
    for (const c of dateColIndices) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell) {
        if (typeof cell.v === "number") {
          cell.z = "dd/mm/yyyy";
        } else if (typeof cell.v === "string" && cell.v.trim()) {
          const rawStr = cell.v.trim();
          const iso = parsePortugueseDate(rawStr, true);
          const serial = dateToExcelSerial(iso);
          if (serial) {
            cell.t = "n";
            cell.v = serial;
            cell.z = rawStr.includes("-") ? "dd-mm-yyyy" : "dd/mm/yyyy";
          }
        }
      }
    }

    // Formatar valores monetários em Euros (€)
    for (const c of currencyColIndices) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell) {
        if (typeof cell.v === "number") {
          cell.z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
        } else if (typeof cell.v === "string" && cell.v.trim()) {
          const val = parsePortugueseAmount(cell.v);
          cell.t = "n";
          cell.v = val;
          cell.z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
        }
      }
    }
  }

  // Pintar linhas reconciliadas a verde. As faturas não reconciliadas ficam sempre por pintar.
  for (let idx = 0; idx < totalRowsInSheet; idx++) {
    const sheetRow = firstDataRow + idx;
    if (reconciledRowIndices.has(idx)) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r: sheetRow, c });
        if (!ws[addr]) {
          ws[addr] = { t: "s", v: "" };
        }
        ws[addr].s = { ...greenStyle };
      }
    }
  }

  // =========================================================================
  // FOLHA 2: Faturas Lançadas na Contabilidade mas NÃO Presentes no e-Fatura
  // (Para o utilizador verificar se pertencem à empresa ou se o NIF estava incorreto)
  // =========================================================================
  interface UnrecPdfItem {
    supplier: string;
    nif: string;
    internalDocNumber?: string;
    documentNumber: string;
    date: string;
    amount: number;
    pdfFileName?: string;
    pageNumber?: number;
    motivo: string;
  }

  const unreconciledPdfInvoices: UnrecPdfItem[] = [];

  for (const s of summary.suppliers) {
    for (const inv of s.allPdfInvoices) {
      if (!inv.isReconciled) {
        let motivo = "Lançado na contabilidade mas ausente no e-Fatura (confirmar se pertence à empresa)";
        if (s.status === "nao_reconciliado" && s.excelInvoicesCount === 0) {
          motivo = "Fornecedor não tem qualquer movimento registado no e-Fatura da AT";
        } else if (s.status === "parcialmente_reconciliado") {
          motivo = "Fatura/valor lançado na contabilidade mas sem correspondência no e-Fatura nesta data";
        }

        unreconciledPdfInvoices.push({
          supplier: s.supplierName,
          nif: s.nif || inv.nif || "N/A",
          internalDocNumber: inv.internalDocNumber || "—",
          documentNumber: inv.documentNumber || "DOC",
          date: inv.date,
          amount: inv.amount,
          pdfFileName: inv.pdfFileName,
          pageNumber: inv.pageNumber,
          motivo,
        });
      }
    }
  }

  // Ordenar por fornecedor e data
  unreconciledPdfInvoices.sort((a, b) => {
    const comp = a.supplier.localeCompare(b.supplier);
    if (comp !== 0) return comp;
    return a.date.localeCompare(b.date);
  });

  const sheet2Headers = [
    "Fornecedor",
    "NIF",
    "Nº Interno",
    "Nº Documento",
    "Data Contabilidade",
    "Valor Lançado (€)",
    "Estado",
    "Situação / Ação a Realizar",
    "Documento de Origem",
    "Página no PDF",
  ];

  const sheet2Data: any[][] = [sheet2Headers];
  let totalUnrecAmount = 0;

  for (const item of unreconciledPdfInvoices) {
    totalUnrecAmount += item.amount;
    const dateSerial = dateToExcelSerial(item.date) ?? item.date;
    sheet2Data.push([
      item.supplier,
      item.nif,
      item.internalDocNumber || "—",
      item.documentNumber,
      dateSerial,
      item.amount,
      "Não Reconciliado",
      item.motivo,
      item.pdfFileName || "Extracto Contabilidade",
      item.pageNumber ? `Pág. ${item.pageNumber}` : "—",
    ]);
  }

  // Linha de totalização no final
  sheet2Data.push([]);
  sheet2Data.push([
    "TOTAL NÃO NO E-FATURA",
    "",
    "",
    `${unreconciledPdfInvoices.length} faturas`,
    "",
    Number(totalUnrecAmount.toFixed(2)),
    "",
    "Confirmar se estas faturas foram emitidas com NIF diferente ou se pertencem à empresa",
    "",
    "",
  ]);

  const wsUnrec = XLSX.utils.aoa_to_sheet(sheet2Data);

  // Larguras de colunas da Folha 2
  wsUnrec["!cols"] = [
    { wch: 38 }, // Fornecedor
    { wch: 15 }, // NIF
    { wch: 14 }, // Nº Interno
    { wch: 22 }, // Nº Documento
    { wch: 16 }, // Data Contabilidade
    { wch: 16 }, // Valor (€)
    { wch: 18 }, // Estado
    { wch: 65 }, // Situação / Ação
    { wch: 32 }, // Ficheiro
    { wch: 14 }, // Página
  ];

  // =========================================================================
  // FOLHA 2: Faturas com Valores Iguais / A Confirmar (Suspeitas de Duplicado)
  // =========================================================================
  const equalGroups = summary.equalValueGroups || [];
  const sheetEqualHeaders = [
    "Fornecedor",
    "NIF",
    "Data / Período",
    "Valor (€)",
    "Qtd. e-Fatura",
    "Qtd. Contabilidade",
    "Documentos no e-Fatura",
    "Documentos na Contabilidade",
    "Estado",
    "Situação / Ação Recomendada",
  ];

  const sheetEqualData: any[][] = [sheetEqualHeaders];

  if (equalGroups.length > 0) {
    for (const g of equalGroups) {
      const efDocsStr = g.excelInvoices.map((i) => `${i.documentNumber} (${i.date})`).join("; ") || "—";
      const mdiDocsStr = g.pdfInvoices.map((i) => `${i.documentNumber || i.internalDocNumber || "DOC"} (${i.date})`).join("; ") || "—";
      const estadoStr =
        g.status === "confirmado"
          ? "Confirmado (1-a-1)"
          : g.status === "a_verificar"
          ? "A Verificar"
          : g.status === "so_excel"
          ? "Só no e-Fatura"
          : "Só na Contabilidade";

      sheetEqualData.push([
        g.supplierName,
        g.nif || "N/A",
        g.date,
        g.amount,
        g.excelCount,
        g.pdfCount,
        efDocsStr,
        mdiDocsStr,
        estadoStr,
        g.note,
      ]);
    }
  } else {
    sheetEqualData.push([
      "Sem valores repetidos a verificar",
      "—",
      "—",
      0,
      0,
      0,
      "—",
      "—",
      "Conforme",
      "Nenhuma fatura com suspeita de duplicado detetada (todos os valores iguais possuem datas ou números distintos confirmados).",
    ]);
  }

  const wsEqual = XLSX.utils.aoa_to_sheet(sheetEqualData);
  wsEqual["!cols"] = [
    { wch: 34 }, // Fornecedor
    { wch: 14 }, // NIF
    { wch: 22 }, // Data
    { wch: 14 }, // Valor
    { wch: 14 }, // Qtd e-Fatura
    { wch: 14 }, // Qtd Contab
    { wch: 38 }, // Doc e-Fatura
    { wch: 38 }, // Doc Contab
    { wch: 20 }, // Estado
    { wch: 60 }, // Situação
  ];

  const unrecHeaderStyle = {
    fill: { patternType: "solid", fgColor: { rgb: "1E293B" } }, // Navy escuro
    font: { color: { rgb: "FFFFFF" }, bold: true },
    alignment: { vertical: "center" },
  };

  // Estilos do cabeçalho de wsEqual
  for (let c = 0; c < sheetEqualHeaders.length; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c });
    if (wsEqual[addr]) wsEqual[addr].s = unrecHeaderStyle;
  }

  const yellowBadge = {
    fill: { patternType: "solid", fgColor: { rgb: "FEF3C7" } }, // Amarelo suave
    font: { color: { rgb: "92400E" }, bold: true },
    alignment: { horizontal: "center" },
  };

  const greenBadge = {
    fill: { patternType: "solid", fgColor: { rgb: "D1FAE5" } }, // Verde suave
    font: { color: { rgb: "065F46" }, bold: true },
    alignment: { horizontal: "center" },
  };

  for (let idx = 0; idx < (equalGroups.length > 0 ? equalGroups.length : 1); idx++) {
    const r = idx + 1;
    const g = equalGroups[idx];
    const amtAddr = XLSX.utils.encode_cell({ r, c: 3 });
    if (wsEqual[amtAddr]) {
      wsEqual[amtAddr].t = "n";
      wsEqual[amtAddr].z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
    }

    const statusAddr = XLSX.utils.encode_cell({ r, c: 8 });
    if (wsEqual[statusAddr]) {
      wsEqual[statusAddr].s = g && g.status === "confirmado" ? greenBadge : (equalGroups.length === 0 ? greenBadge : yellowBadge);
    }
  }

  // Adicionar Folha 2: Valores Iguais (A Confirmar)
  XLSX.utils.book_append_sheet(wb, wsEqual, "Valores Iguais (A Confirmar)");

  // =========================================================================
  // FOLHA 3: Faturas Não Reconciliadas da Contabilidade (MDI / PDFs)
  // =========================================================================
  // Estilos da Folha 3
  const warningBadgeStyle = {
    fill: { patternType: "solid", fgColor: { rgb: "FEE2E2" } }, // Rose/vermelho suave
    font: { color: { rgb: "991B1B" }, bold: true },
    alignment: { horizontal: "center" },
  };

  const totalRowStyle = {
    fill: { patternType: "solid", fgColor: { rgb: "F1F5F9" } },
    font: { bold: true },
  };

  // Aplicar estilos ao cabeçalho da Folha 3
  for (let c = 0; c < sheet2Headers.length; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c });
    if (wsUnrec[addr]) wsUnrec[addr].s = unrecHeaderStyle;
  }

  // Aplicar estilos e formatação às linhas de dados da Folha 3
  for (let r = 1; r <= unreconciledPdfInvoices.length; r++) {
    const dateAddr = XLSX.utils.encode_cell({ r, c: 4 });
    if (wsUnrec[dateAddr]) {
      wsUnrec[dateAddr].z = "dd/mm/yyyy";
      wsUnrec[dateAddr].s = { alignment: { horizontal: "center" } };
    }

    const amountAddr = XLSX.utils.encode_cell({ r, c: 5 });
    if (wsUnrec[amountAddr]) {
      wsUnrec[amountAddr].z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
    }

    const statusAddr = XLSX.utils.encode_cell({ r, c: 6 });
    if (wsUnrec[statusAddr]) {
      wsUnrec[statusAddr].s = warningBadgeStyle;
    }
  }

  // Aplicar estilos à linha de total
  const totalRowIdx = unreconciledPdfInvoices.length + 2;
  for (let c = 0; c < sheet2Headers.length; c++) {
    const addr = XLSX.utils.encode_cell({ r: totalRowIdx, c });
    if (wsUnrec[addr]) wsUnrec[addr].s = totalRowStyle;
  }
  const totalAmountAddr = XLSX.utils.encode_cell({ r: totalRowIdx, c: 5 });
  if (wsUnrec[totalAmountAddr]) {
    wsUnrec[totalAmountAddr].z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
  }

  // Adicionar Folha 3: Não no e-Fatura (Contab)
  XLSX.utils.book_append_sheet(wb, wsUnrec, "Não no e-Fatura (Contab)");

  // Gerar e descarregar ficheiro
  const baseName = originalFile.name.replace(/\.[^/.]+$/, "");
  const finalFileName = outputFileName || `${baseName}_RECONCILIADO_PINTADO.xlsx`;

  saveWorkbook(wb, finalFileName);

  return {
    reconciledCount: reconciledRowIndices.size,
    totalCount: totalExcelInvoices,
    unreconciledPdfCount: unreconciledPdfInvoices.length,
    unreconciledPdfAmount: Number(totalUnrecAmount.toFixed(2)),
  };
}

/**
 * Exporta os resultados da reconciliação para um ficheiro Excel (.xlsx) profissional
 * composto por 3 folhas de cálculo:
 * 1. Resumo por Fornecedor
 * 2. Dias Não Reconciliados
 * 3. Faturas Sem Correspondência (inclui movimentos lançados só na contabilidade)
 */
export function exportReconciliationToExcel(
  summary: GlobalReconciliationSummary,
  fileName: string = "Reconciliacao_Faturas_Interconta.xlsx"
): void {
  const wb = XLSX.utils.book_new();

  // FOLHA 1: Resumo Fornecedores
  const sheet1Data: any[][] = [
    [
      "Fornecedor",
      "NIF",
      "Total Excel (€)",
      "Total Contabilidade (€)",
      "Diferença (€)",
      "Qtd. Faturas Excel",
      "Qtd. Faturas Contab.",
      "Dias Reconciliados",
      "Dias Divergentes",
      "Estado",
    ],
  ];

  for (const s of summary.suppliers) {
    const estadoLabels: Record<string, string> = {
      reconciliado: "Reconciliado",
      parcialmente_reconciliado: "Parcialmente Reconciliado",
      nao_reconciliado: "Não Reconciliado",
    };

    sheet1Data.push([
      s.supplierName,
      s.nif || "N/A",
      s.totalExcel,
      s.totalPdf,
      s.difference,
      s.excelInvoicesCount,
      s.pdfInvoicesCount,
      s.correctDaysCount,
      s.discrepantDaysCount,
      estadoLabels[s.status] || s.status,
    ]);
  }

  const ws1 = XLSX.utils.aoa_to_sheet(sheet1Data);
  for (let r = 1; r <= summary.suppliers.length; r++) {
    for (const c of [2, 3, 4]) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (ws1[addr]) ws1[addr].z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
    }
  }
  XLSX.utils.book_append_sheet(wb, ws1, "Resumo Fornecedores");

  // FOLHA 2: Dias Não Reconciliados
  const sheet2Data: any[][] = [
    [
      "Fornecedor",
      "NIF",
      "Data",
      "Total Excel (€)",
      "Total Contabilidade (€)",
      "Diferença (€)",
      "Faturas Excel (Nº e Valor)",
      "Faturas Contabilidade (Nº e Valor)",
      "Situação",
    ],
  ];

  for (const s of summary.suppliers) {
    for (const d of s.dayDiscrepancies) {
      const situacaoLabels: Record<string, string> = {
        diferenca: "Diferença de Valores",
        apenas_excel: "Existe apenas no Excel",
        apenas_pdf: "Existe apenas na Contabilidade",
      };

      const excelDocsStr = d.excelInvoices
        .map((inv) => `${inv.documentNumber} (${inv.amount.toFixed(2)} €)`)
        .join("; ");

      const pdfDocsStr = d.pdfInvoices
        .map((inv) => `${inv.documentNumber} (${inv.amount.toFixed(2)} €)`)
        .join("; ");

      const dateSerial = dateToExcelSerial(d.date) ?? d.date;

      sheet2Data.push([
        s.supplierName,
        s.nif || "N/A",
        dateSerial,
        d.totalExcel,
        d.totalPdf,
        d.difference,
        excelDocsStr || "Nenhum",
        pdfDocsStr || "Nenhum",
        situacaoLabels[d.status] || d.status,
      ]);
    }
  }

  const ws2 = XLSX.utils.aoa_to_sheet(sheet2Data);
  for (let r = 1; r < sheet2Data.length; r++) {
    const dateAddr = XLSX.utils.encode_cell({ r, c: 2 });
    if (ws2[dateAddr] && typeof ws2[dateAddr].v === "number") {
      ws2[dateAddr].z = "dd/mm/yyyy";
    }
    for (const c of [3, 4, 5]) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (ws2[addr]) ws2[addr].z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
    }
  }
  XLSX.utils.book_append_sheet(wb, ws2, "Dias Não Reconciliados");

  // FOLHA 3: Faturas Sem Correspondência / Só na Contabilidade
  const sheet3Data: any[][] = [
    [
      "Origem",
      "Fornecedor",
      "NIF",
      "Nº Interno",
      "Nº Documento",
      "Data",
      "Valor Total (€)",
      "Situação / Observações",
    ],
  ];

  // 1. Faturas que existem no Excel mas não na contabilidade
  for (const s of summary.suppliers) {
    for (const inv of s.allExcelInvoices) {
      if (!inv.isReconciled) {
        const dateSerial = dateToExcelSerial(inv.date) ?? inv.date;
        sheet3Data.push([
          "A – Excel (e-Fatura)",
          inv.supplierRaw,
          inv.nif || s.nif || "N/A",
          "—",
          inv.documentNumber,
          dateSerial,
          inv.amount,
          "Consta no e-Fatura mas NÃO foi lançada na contabilidade",
        ]);
      }
    }
  }

  // 2. Faturas que existem na contabilidade mas NÃO no e-Fatura
  for (const s of summary.suppliers) {
    for (const inv of s.allPdfInvoices) {
      if (!inv.isReconciled) {
        const dateSerial = dateToExcelSerial(inv.date) ?? inv.date;
        sheet3Data.push([
          "B – Contabilidade (PDF)",
          inv.supplierRaw,
          inv.nif || s.nif || "N/A",
          inv.internalDocNumber || "—",
          inv.documentNumber,
          dateSerial,
          inv.amount,
          inv.pdfFileName
            ? `Lançado na contabilidade (${inv.pdfFileName}, Pág. ${inv.pageNumber || 1}) mas ausente no e-Fatura (confirmar se pertence à empresa)`
            : "Lançado na contabilidade mas ausente no e-Fatura (confirmar se pertence à empresa)",
        ]);
      }
    }
  }

  const ws3 = XLSX.utils.aoa_to_sheet(sheet3Data);
  for (let r = 1; r < sheet3Data.length; r++) {
    const dateAddr = XLSX.utils.encode_cell({ r, c: 5 });
    if (ws3[dateAddr] && typeof ws3[dateAddr].v === "number") {
      ws3[dateAddr].z = "dd/mm/yyyy";
    }
    const amtAddr = XLSX.utils.encode_cell({ r, c: 6 });
    if (ws3[amtAddr]) ws3[amtAddr].z = '#,##0.00\\ "€";[Red]-#,##0.00\\ "€"';
  }
  XLSX.utils.book_append_sheet(wb, ws3, "Faturas Sem Correspondência");

  // Gravar e descarregar no browser
  saveWorkbook(wb, fileName);
}
