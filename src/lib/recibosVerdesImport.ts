import * as XLSX from "xlsx";
import "./xlsxSetup";
import {
  MICRODIGITAL_HEADERS,
  MICRODIGITAL_SHEET_NAME,
  MICRODIGITAL_FILE_NAME,
  parseAccount,
  parseBankAmount,
  parseBankDate,
} from "./bankImport";

/**
 * Importação de Recibos Verdes (Portal das Finanças / SIRE) para a contabilidade Microdigital.
 *
 * Entrada: ficheiro .csv (separado por `;`) ou .xlsx/.xls exportado do Portal das Finanças com:
 *   Referência | Tipo Documento | Situação | Data da Transação | Motivo Emissão |
 *   Data de Emissão | NIF Adquirente | Nome do Adquirente | base (ou Valor Tributável) |
 *   Valor do IVA | Valor do IRS | Total do Documento
 *
 * Saída: ficheiro .xls no formato exato de 20 colunas aceite pelo Microdigital
 * (folha "dia332019010269"), idêntico à Importação Bancária mas com preenchimento de
 * CTIPODESCR, CCONTRIBUINTE e CPAIS na linha da conta de pagamento (ex: 111).
 */

export interface RecibosVerdesConfig {
  diario: number;
  descritivo: number;
  tipoDescr: string; // ex: "FR" ou "VD"
  textoDescritivo?: string; // se vazio, usa o Nome do Adquirente (ou Tipo Documento)
  contaBase: string | number; // Crédito (defeito: 72112)
  contaIva: string | number; // Crédito (defeito: 2433112)
  contaRetencao: string | number; // Débito (defeito: 2422)
  contaPago: string | number; // Débito (defeito: 111)
}

export const MAX_MICRODIGITAL_DESCRITIVO_LEN = 45;

export const DEFAULT_RECIBOS_VERDES_ACCOUNTS = {
  contaBase: "72112",
  contaIva: "2433112",
  contaRetencao: "2422",
  contaPago: "111",
  tipoDescr: "CV",
};

export interface ReciboVerdeMovement {
  sourceRow: number; // linha no ficheiro original (1-based)
  referencia: string;
  documento: string | number; // nº do documento extraído para CDOCUMENTO
  tipoDocumento: string;
  situacao: string;
  year: number;
  month: number;
  day: number;
  nif: string;
  pais: string;
  nomeAdquirente: string;
  base: number;
  iva: number;
  irs: number;
  total: number;
  isCreditNote: boolean;
}

export interface ReciboVerdeParseIssue {
  sourceRow: number;
  type: "anulado" | "aviso";
  message: string;
}

export interface ReciboVerdeImportLine {
  movementIndex: number;
  numero: number; // NINTERNO (Diário + MM + seq)
  documento: string | number; // CDOCUMENTO
  year: number;
  month: number;
  day: number;
  conta: string | number;
  debito: number;
  credito: number;
  description: string;
  tipoDescr: string;
  nif: string;
  pais: string;
  role: "base" | "iva" | "retencao" | "pago";
}

export interface ReciboVerdeColumnMapping {
  refCol: number;
  tipoCol: number;
  situacaoCol: number;
  dataTransacaoCol: number;
  dataEmissaoCol: number;
  nifCol: number;
  nomeCol: number;
  baseCol: number;
  ivaCol: number;
  irsCol: number;
  totalCol: number;
  headerRow: number;
}

const pad = (n: number, len: number) => String(n).padStart(len, "0");
const round2 = (n: number) => Math.round(n * 100) / 100;

function normalizeHeader(v: unknown): string {
  return String(v ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Determina o código de país (CPAIS) compatível com Microdigital a partir do NIF. */
export function detectPaisFromNif(rawNif: string): string {
  const clean = rawNif.replace(/\s+/g, "").toUpperCase();
  if (!clean) return "";
  if (/^\d{9}$/.test(clean)) return "P";
  const prefix = clean.match(/^([A-Z]{2})/)?.[1];
  if (prefix) {
    if (prefix === "PT") return "P";
    if (prefix === "ES") return "ESP";
    return prefix;
  }
  return "P";
}

/** Extrai o número de documento a partir da Referência (ex: "FR ATSIRE01FR/411" -> 411). */
export function extractDocNumber(referencia: string): string | number {
  const s = referencia.trim();
  if (!s) return "";
  const slashIdx = s.lastIndexOf("/");
  if (slashIdx !== -1 && slashIdx < s.length - 1) {
    const tail = s.slice(slashIdx + 1).trim();
    if (/^\d+$/.test(tail)) return Number(tail);
    if (tail) return tail;
  }
  if (/^\d+$/.test(s)) return Number(s);
  return s;
}

/** Deteta automaticamente o mapeamento das colunas do ficheiro de Recibos Verdes. */
export function detectRecibosVerdesColumns(rows: unknown[][]): ReciboVerdeColumnMapping | null {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length < 5) continue;

    let refCol = -1;
    let tipoCol = -1;
    let situacaoCol = -1;
    let dataTransacaoCol = -1;
    let dataEmissaoCol = -1;
    let nifCol = -1;
    let nomeCol = -1;
    let baseCol = -1;
    let ivaCol = -1;
    let irsCol = -1;
    let totalCol = -1;

    row.forEach((cell, idx) => {
      const h = normalizeHeader(cell);
      if (!h) return;
      if (refCol === -1 && (h.includes("referencia") || h === "ref" || h.includes("n. documento") || h.includes("nº documento"))) {
        refCol = idx;
      } else if (tipoCol === -1 && h.includes("tipo") && h.includes("doc")) {
        tipoCol = idx;
      } else if (situacaoCol === -1 && (h.includes("situacao") || h === "estado")) {
        situacaoCol = idx;
      } else if (dataEmissaoCol === -1 && h.includes("data") && h.includes("emissao")) {
        dataEmissaoCol = idx;
      } else if (dataTransacaoCol === -1 && h.includes("data") && (h.includes("transac") || h.includes("prestac"))) {
        dataTransacaoCol = idx;
      } else if (nifCol === -1 && (h.includes("nif") || h.includes("contribuinte"))) {
        nifCol = idx;
      } else if (nomeCol === -1 && (h.includes("nome") || h.includes("adquirente") || h.includes("cliente"))) {
        nomeCol = idx;
      } else if (baseCol === -1 && (h === "base" || h.includes("tributavel") || h.includes("base tribut") || h.includes("valor base") || h.includes("importancia"))) {
        baseCol = idx;
      } else if (ivaCol === -1 && h.includes("iva")) {
        ivaCol = idx;
      } else if (irsCol === -1 && (h.includes("irs") || h.includes("retencao"))) {
        irsCol = idx;
      } else if (totalCol === -1 && (h.includes("total") || h.includes("liquido"))) {
        totalCol = idx;
      }
    });

    const hasDate = dataEmissaoCol !== -1 || dataTransacaoCol !== -1;
    const hasValues = baseCol !== -1 || totalCol !== -1;
    if (hasDate && hasValues) {
      return {
        refCol,
        tipoCol,
        situacaoCol,
        dataTransacaoCol,
        dataEmissaoCol,
        nifCol,
        nomeCol,
        baseCol,
        ivaCol,
        irsCol,
        totalCol,
        headerRow: r,
      };
    }
  }
  return null;
}

/** Faz parse de linhas brutas (CSV ou Excel) em movimentos de Recibos Verdes. */
export function parseRecibosVerdesRows(rows: unknown[][]): {
  movements: ReciboVerdeMovement[];
  issues: ReciboVerdeParseIssue[];
} {
  const movements: ReciboVerdeMovement[] = [];
  const issues: ReciboVerdeParseIssue[] = [];

  const mapping = detectRecibosVerdesColumns(rows);
  if (!mapping) {
    issues.push({
      sourceRow: 1,
      type: "aviso",
      message: "Não foi possível identificar os cabeçalhos do ficheiro de Recibos Verdes (Data, Base, IVA, IRS, Total).",
    });
    return { movements, issues };
  }

  for (let idx = mapping.headerRow + 1; idx < rows.length; idx++) {
    const row = rows[idx];
    const sourceRow = idx + 1;
    if (!Array.isArray(row) || row.every((c) => c === null || c === undefined || String(c).trim() === "")) {
      continue;
    }

    const referencia = mapping.refCol !== -1 ? String(row[mapping.refCol] ?? "").trim() : "";
    const tipoDocumento = mapping.tipoCol !== -1 ? String(row[mapping.tipoCol] ?? "").trim() : "Fatura-Recibo";
    const situacao = mapping.situacaoCol !== -1 ? String(row[mapping.situacaoCol] ?? "").trim() : "Emitido";

    // Ignorar documentos anulados
    if (/anulad/i.test(situacao)) {
      issues.push({
        sourceRow,
        type: "anulado",
        message: `Documento anulado (${referencia || `linha ${sourceRow}`}) — ignorado na importação.`,
      });
      continue;
    }

    // Preferir Data de Emissão; fallback para Data da Transação
    const rawDateEmissao = mapping.dataEmissaoCol !== -1 ? row[mapping.dataEmissaoCol] : null;
    const rawDateTrans = mapping.dataTransacaoCol !== -1 ? row[mapping.dataTransacaoCol] : null;
    const date = parseBankDate(rawDateEmissao) || parseBankDate(rawDateTrans);

    if (!date) {
      issues.push({
        sourceRow,
        type: "aviso",
        message: `Data inválida ou em falta (${referencia || `linha ${sourceRow}`}) — linha ignorada.`,
      });
      continue;
    }

    const rawNif = mapping.nifCol !== -1 ? String(row[mapping.nifCol] ?? "").trim() : "";
    const nif = rawNif.replace(/\s+/g, "");
    const pais = detectPaisFromNif(nif);
    const nomeAdquirente = mapping.nomeCol !== -1 ? String(row[mapping.nomeCol] ?? "").trim() : "";

    const rawBase = mapping.baseCol !== -1 ? parseBankAmount(row[mapping.baseCol]) : 0;
    const rawIva = mapping.ivaCol !== -1 ? parseBankAmount(row[mapping.ivaCol]) : 0;
    const rawIrs = mapping.irsCol !== -1 ? parseBankAmount(row[mapping.irsCol]) : 0;
    const rawTotal = mapping.totalCol !== -1 ? parseBankAmount(row[mapping.totalCol]) : 0;

    const isCreditNote =
      /nota\s+de\s+cr[eé]dito|\bnc\b/i.test(tipoDocumento) ||
      referencia.toUpperCase().startsWith("NC ") ||
      rawTotal < 0;

    const base = round2(Math.abs(rawBase));
    const iva = round2(Math.abs(rawIva));
    const irs = round2(Math.abs(rawIrs));
    const total = round2(rawTotal !== 0 ? Math.abs(rawTotal) : Math.max(0, base + iva - irs));

    if (base === 0 && iva === 0 && total === 0) {
      issues.push({
        sourceRow,
        type: "aviso",
        message: `Documento sem valores (${referencia || `linha ${sourceRow}`}) — linha ignorada.`,
      });
      continue;
    }

    // Validar equilíbrio: Base + IVA === IRS + Total
    const expectedTotal = round2(base + iva - irs);
    if (Math.abs(expectedTotal - total) > 0.02) {
      issues.push({
        sourceRow,
        type: "aviso",
        message: `Diferença aritmética em ${referencia || `linha ${sourceRow}`}: Base (${base.toFixed(2)}) + IVA (${iva.toFixed(2)}) - IRS (${irs.toFixed(2)}) = ${expectedTotal.toFixed(2)} €, mas Total = ${total.toFixed(2)} €.`,
      });
    }

    movements.push({
      sourceRow,
      referencia,
      documento: extractDocNumber(referencia) || sourceRow,
      tipoDocumento,
      situacao,
      ...date,
      nif,
      pais,
      nomeAdquirente,
      base,
      iva,
      irs,
      total,
      isCreditNote,
    });
  }

  return { movements, issues };
}

/**
 * Ordena por data (e nº de documento crescente), numera por mês (Diário + MM + 001...)
 * e desdobra cada recibo verde nas respetivas linhas balanceadas:
 *   - Base -> Crédito (72112)
 *   - IVA  -> Crédito (2433112) [se > 0]
 *   - Retenção IRS -> Débito (2422) [se > 0]
 *   - Pago -> Débito (111) [com CTIPODESCR, CCONTRIBUINTE (NIF) e CPAIS]
 */
export function buildRecibosVerdesLines(
  movements: ReciboVerdeMovement[],
  config: RecibosVerdesConfig
): ReciboVerdeImportLine[] {
  const sorted = movements
    .map((m, i) => ({ m, i }))
    .sort((a, b) => {
      const ka = a.m.year * 10000 + a.m.month * 100 + a.m.day;
      const kb = b.m.year * 10000 + b.m.month * 100 + b.m.day;
      if (ka !== kb) return ka - kb;
      const docA = typeof a.m.documento === "number" ? a.m.documento : Number(String(a.m.documento).replace(/\D/g, "")) || 0;
      const docB = typeof b.m.documento === "number" ? b.m.documento : Number(String(b.m.documento).replace(/\D/g, "")) || 0;
      if (docA !== docB) return docA - docB;
      return a.i - b.i;
    })
    .map((x) => x.m);

  const contaBase = parseAccount(config.contaBase) ?? config.contaBase;
  const contaIva = parseAccount(config.contaIva) ?? config.contaIva;
  const contaRetencao = parseAccount(config.contaRetencao) ?? config.contaRetencao;
  const contaPago = parseAccount(config.contaPago) ?? config.contaPago;
  const tipoDescr = (config.tipoDescr || "CV").trim().toUpperCase();
  const fixedDesc = (config.textoDescritivo || "").trim();

  const counters = new Map<string, number>();
  const lines: ReciboVerdeImportLine[] = [];

  sorted.forEach((mv, movementIndex) => {
    const key = `${mv.year}-${mv.month}`;
    const seq = (counters.get(key) || 0) + 1;
    counters.set(key, seq);
    const numero = Number(`${config.diario}${pad(mv.month, 2)}${pad(seq, 3)}`);

    const rawDescription =
      fixedDesc ||
      mv.nomeAdquirente ||
      mv.tipoDocumento ||
      mv.referencia ||
      "FATURA-RECIBO";
    const description = rawDescription
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_MICRODIGITAL_DESCRITIVO_LEN)
      .trim();

    const common = {
      movementIndex,
      numero,
      documento: mv.documento,
      year: mv.year,
      month: mv.month,
      day: mv.day,
      description,
    };

    const pushLine = (
      conta: string | number,
      normalSide: "debito" | "credito",
      amount: number,
      role: ReciboVerdeImportLine["role"],
      withEntity: boolean
    ) => {
      if (amount <= 0) return;
      const side = mv.isCreditNote ? (normalSide === "debito" ? "credito" : "debito") : normalSide;
      lines.push({
        ...common,
        conta,
        debito: side === "debito" ? amount : 0,
        credito: side === "credito" ? amount : 0,
        tipoDescr: withEntity ? (mv.isCreditNote ? "CD" : tipoDescr) : "",
        nif: withEntity ? mv.nif : "",
        pais: withEntity ? mv.pais : "",
        role,
      });
    };

    // 1. Base (Crédito 72112)
    pushLine(contaBase, "credito", mv.base, "base", false);
    // 2. IVA (Crédito 2433112)
    pushLine(contaIva, "credito", mv.iva, "iva", false);
    // 3. Retenção IRS (Débito 2422)
    pushLine(contaRetencao, "debito", mv.irs, "retencao", false);
    // 4. Pago / Recebido (Débito 111) — com CTIPODESCR, CCONTRIBUINTE e CPAIS (tal como no CD - NOVEMBRO.xls)
    pushLine(contaPago, "debito", mv.total, "pago", true);
  });

  return lines;
}

/** Converte as linhas para o formato exato das 20 colunas Microdigital. */
export function toRecibosVerdesMicrodigitalRows(
  lines: ReciboVerdeImportLine[],
  config: RecibosVerdesConfig
): (string | number)[][] {
  return lines.map((l) => [
    config.diario,
    l.day,
    l.month,
    l.year,
    l.numero,
    l.documento,
    l.conta,
    l.debito,
    l.credito,
    config.descritivo,
    l.description,
    l.tipoDescr,
    l.nif,
    l.pais,
    "",
    "",
    0,
    l.day,
    l.month,
    l.year,
  ]);
}

/** Constrói o livro .xls com a folha única de dados ("dia332019010269"). */
export function buildRecibosVerdesWorkbook(
  lines: ReciboVerdeImportLine[],
  config: RecibosVerdesConfig
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const wsData = XLSX.utils.aoa_to_sheet([
    MICRODIGITAL_HEADERS,
    ...toRecibosVerdesMicrodigitalRows(lines, config),
  ]);
  wsData["!cols"] = [5, 5, 6, 5, 10, 13, 10, 10, 10, 8, 36, 12, 15, 6, 7, 5, 5, 6, 7, 7].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, wsData, MICRODIGITAL_SHEET_NAME);
  return wb;
}

/** Gera e descarrega o ficheiro .xls (BIFF8) pronto a importar no Microdigital. */
export function downloadRecibosVerdesFile(
  lines: ReciboVerdeImportLine[],
  config: RecibosVerdesConfig,
  fileName = MICRODIGITAL_FILE_NAME
) {
  const wb = buildRecibosVerdesWorkbook(lines, config);
  const buffer = XLSX.write(wb, { bookType: "xls", type: "array" });
  const blob = new Blob([buffer], { type: "application/vnd.ms-excel" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.style.display = "none";
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 2000);
}

/** Faz parse de texto CSV separado por `;` ou `,` respeitando aspas. */
export function parseCsvTextToRows(text: string): unknown[][] {
  const cleaned = text.replace(/^\uFEFF/, "");
  const rawLines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (rawLines.length === 0) return [];

  // Detetar delimitador na primeira linha (`;` é padrão AT Portugal)
  const first = rawLines[0];
  const semiCount = (first.match(/;/g) || []).length;
  const commaCount = (first.match(/,/g) || []).length;
  const delim = semiCount >= commaCount ? ";" : ",";

  return rawLines.map((line) => {
    const cells: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delim && !inQuotes) {
        cells.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  });
}

/** Lê ficheiro CSV (UTF-8 ou Windows-1252) ou Excel (.xls/.xlsx) de Recibos Verdes. */
export async function readRecibosVerdesFile(file: File): Promise<unknown[][]> {
  const buf = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) {
    const bytes = new Uint8Array(buf);
    let text = new TextDecoder("utf-8").decode(bytes);
    if (text.includes("\uFFFD")) {
      text = new TextDecoder("windows-1252").decode(bytes);
    }
    return parseCsvTextToRows(text);
  }
  const wb = XLSX.read(new Uint8Array(buf), { type: "array", cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }) as unknown[][];
}
