import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import XLSX from "xlsx-js-style";
import { exportOriginalExcelHighlighted } from "../lib/excelExport";

describe("Check Export Cells Formatting", () => {
  it("should preserve original cell values and apply date and euro format", async () => {
    const excelBuffer = fs.readFileSync("test_real_data/E-FATURA MARGARIDA F RIBEIRO.xls");
    const cleanArrayBuffer = excelBuffer.buffer.slice(
      excelBuffer.byteOffset,
      excelBuffer.byteOffset + excelBuffer.byteLength
    );
    const fakeFile = {
      name: "E-FATURA MARGARIDA F RIBEIRO.xls",
      arrayBuffer: async () => cleanArrayBuffer,
    } as any;

    const fakeSummary = {
      suppliers: [
        {
          supplierKey: "508225442",
          supplierName: "Nuno Castro",
          status: "reconciliado",
          allExcelInvoices: [
            { id: "e1", isReconciled: true, excelRowIndex: 0 },
            { id: "e2", isReconciled: true, excelRowIndex: 1 },
          ],
          allPdfInvoices: [],
          excelInvoicesCount: 2,
          pdfInvoicesCount: 2,
          dayDiscrepancies: [],
        },
      ],
      totalExcel: 0,
      totalPdf: 0,
      totalDifference: 0,
      reconciledSuppliersCount: 1,
      partialSuppliersCount: 0,
      notReconciledSuppliersCount: 0,
      orphanExcelCount: 0,
      orphanPdfCount: 0,
    } as any;

    const outPath = path.resolve(process.cwd(), "test_real_data/test_out_inspect.xlsx");
    await exportOriginalExcelHighlighted(fakeFile, fakeSummary, outPath);

    const wb = XLSX.readFile(outPath);
    const ws = wb.Sheets[wb.SheetNames[0]];

    console.log("\n=== test_out_inspect.xlsx Row 2 (r=1) ===");
    for (let c = 0; c <= 6; c++) {
      const addr = XLSX.utils.encode_cell({ r: 1, c });
      console.log(addr, ":", ws[addr]);
    }

    console.log("\n=== test_out_inspect.xlsx Row 3 (r=2) ===");
    for (let c = 0; c <= 6; c++) {
      const addr = XLSX.utils.encode_cell({ r: 2, c });
      console.log(addr, ":", ws[addr]);
    }

    // Verify cell A2 (Setor)
    expect(ws["A2"]?.v).toBe("Saúde");
    // Verify cell B2 (Emitente)
    expect(ws["B2"]?.v).toContain("Maria do Sameiro");
    // Verify cell E2 (Data Emissão) has date formatted display
    expect(ws["E2"]?.w).toBe("23/01/2026");
    // Verify cell F2 (Total) has currency formatted display
    expect(ws["F2"]?.w).toBe("10.47 €");
  });

  it("should merge NIF Emitente (col B) and Nome Emitente (col C) into a single Emitente column", async () => {
    const srcWb = XLSX.utils.book_new();
    const srcWs = XLSX.utils.aoa_to_sheet([
      ["Setor", "NIF Emitente", "Nome Emitente", "Nº Fatura", "ATCUD", "Tipo", "Data Emissão", "Total", "IVA", "Base Tributável"],
      ["Outros", "142328057", "LUIS PEREIRA FERNANDES", "FR ATSIRE01FR/22", "JJMKR2XX-22", "Fatura-Recibo", "07-11-2026", "501,75 €", "0,00 €", "501,75 €"],
      ["", "178749133", "JOAQUIM GONÇALVES MENDES", "FT FA.2026/94", "J6ZYPF7F-94", "Fatura", "11-11-2026", "10,00 €", "1,87 €", "8,13 €"],
    ]);
    XLSX.utils.book_append_sheet(srcWb, srcWs, "Sheet1");
    const srcBuf = XLSX.write(srcWb, { bookType: "xlsx", type: "array" });

    const fakeFile = {
      name: "e-fatura-reciol.xlsx",
      arrayBuffer: async () =>
        srcBuf instanceof ArrayBuffer ? srcBuf : srcBuf.buffer.slice(srcBuf.byteOffset, srcBuf.byteOffset + srcBuf.byteLength),
    } as any;

    const fakeSummary = {
      suppliers: [
        {
          supplierKey: "142328057",
          supplierName: "LUIS PEREIRA FERNANDES",
          status: "reconciliado",
          allExcelInvoices: [
            { id: "e1", isReconciled: true, excelRowIndex: 0 },
            { id: "e2", isReconciled: false, excelRowIndex: 1 },
          ],
          allPdfInvoices: [],
          excelInvoicesCount: 2,
          pdfInvoicesCount: 1,
          dayDiscrepancies: [],
        },
      ],
      totalExcel: 511.75,
      totalPdf: 501.75,
      totalDifference: 10,
      reconciledSuppliersCount: 1,
      partialSuppliersCount: 0,
      notReconciledSuppliersCount: 0,
      orphanExcelCount: 0,
      orphanPdfCount: 0,
    } as any;

    const outPath = "test_merged_emitente.xlsx";
    await exportOriginalExcelHighlighted(fakeFile, fakeSummary, outPath);

    const wb = XLSX.readFile(outPath);
    const ws = wb.Sheets[wb.SheetNames[0]];

    // Header merged & ATCUD removed: B1 = "Emitente", C1 = "Nº Fatura", D1 = "Tipo", E1 = "Data Emissão", F1 = "Total", H1 = "Base Tributável", I1 = undefined
    expect(ws["A1"]?.v).toBe("Setor");
    expect(ws["B1"]?.v).toBe("Emitente");
    expect(ws["C1"]?.v).toBe("Nº Fatura");
    expect(ws["D1"]?.v).toBe("Tipo");
    expect(ws["E1"]?.v).toBe("Data Emissão");
    expect(ws["F1"]?.v).toBe("Total");
    expect(ws["H1"]?.v).toBe("Base Tributável");
    expect(ws["I1"]).toBeUndefined();

    // Data rows merged into B2 and B3, without ATCUD
    expect(ws["B2"]?.v).toBe("142328057 - LUIS PEREIRA FERNANDES");
    expect(ws["C2"]?.v).toBe("FR ATSIRE01FR/22");
    expect(ws["D2"]?.v).toBe("Fatura-Recibo");
    expect(ws["F2"]?.v).toBe(501.75);
    expect(ws["B3"]?.v).toBe("178749133 - JOAQUIM GONÇALVES MENDES");
    expect(ws["C3"]?.v).toBe("FT FA.2026/94");
    expect(ws["D3"]?.v).toBe("Fatura");
    expect(ws["F3"]?.v).toBe(10);

    try { fs.unlinkSync(outPath); } catch { /* ignore */ }
  });
});
