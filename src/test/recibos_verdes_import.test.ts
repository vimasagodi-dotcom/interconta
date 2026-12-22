import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import {
  MAX_MICRODIGITAL_DESCRITIVO_LEN,
  buildRecibosVerdesLines,
  buildRecibosVerdesWorkbook,
  parseCsvTextToRows,
  parseRecibosVerdesRows,
  toRecibosVerdesMicrodigitalRows,
} from "../lib/recibosVerdesImport";
import { MICRODIGITAL_HEADERS, MICRODIGITAL_SHEET_NAME } from "../lib/bankImport";

const SAMPLE_CSV = `\uFEFFReferência;Tipo Documento;Situação;Data da Transação;Motivo Emissão;Data de Emissão;NIF Adquirente;Nome do Adquirente;base;Valor do IVA (em euros);Valor do IRS (em euros);Total do Documento (em euros)
FR ATSIRE01FR/411;Fatura-Recibo;Emitido;30-11-2026;Pagamento dos bens ou dos serviços;30-11-2026;507382315;BARCELINOX CONSTRUÇÕES EM INOX UNIPESSOAL LDA;150;34,5;34,5;150
FR ATSIRE01FR/407;Fatura-Recibo;Emitido;26-11-2026;Pagamento dos bens ou dos serviços;26-11-2026;516565753;S I HERITAGE LDA;24,39;5,61;0;30
FR ATSIRE01FR/403;Fatura-Recibo;Emitido;24-11-2026;Pagamento dos bens ou dos serviços;24-11-2026;507258061;JATICONSTRUÇÃO CONSTRUÇÃO MANUTENÇÃO E RENOVAÇÃO DE EDIFICIOS LDA;30;6,9;6,9;30
FR ATSIRE01FR/401;Fatura-Recibo;Anulado;20-11-2026;Pagamento dos bens ou dos serviços;20-11-2026;516601032;MANUEL OLIVEIRA RODRIGUES UNIPESSOAL LDA;45;10,35;0;55,35
FR ATSIRE01FR/398;Fatura-Recibo;Anulado;19-11-2026;Pagamento dos bens ou dos serviços;19-11-2026;507382315;BARCELINOX CONSTRUÇÕES EM INOX UNIPESSOAL LDA;1098;252,54;274,5;1076,04
FR ATSIRE01FR/397;Fatura-Recibo;Emitido;17-11-2026;Pagamento dos bens ou dos serviços;17-11-2026;228052726;;378,05;86,95;0;465
FR ATSIRE01FR/394;Fatura-Recibo;Emitido;05-11-2026;Pagamento dos bens ou dos serviços;06-11-2026;211630284;;12,7;2,92;0;15,62`;

describe("Importação de Recibos Verdes (Microdigital)", () => {
  it("ignora documentos anulados e extrai corretamente os emitidos", () => {
    const rows = parseCsvTextToRows(SAMPLE_CSV);
    const { movements, issues } = parseRecibosVerdesRows(rows);

    expect(movements).toHaveLength(5);
    expect(issues.filter((i) => i.type === "anulado")).toHaveLength(2);

    // Recibo 394 deve usar Data de Emissão (06-11-2026)
    const m394 = movements.find((m) => m.documento === 394);
    expect(m394).toBeDefined();
    expect(m394!.day).toBe(6);
    expect(m394!.month).toBe(11);
    expect(m394!.year).toBe(2026);
    expect(m394!.nif).toBe("211630284");
    expect(m394!.pais).toBe("P");
  });

  it("gera linhas balanceadas com Base (72112 Créd), IVA (2433112 Créd), Retenção (2422 Déb) e Pago (111 Déb) + NIF", () => {
    const rows = parseCsvTextToRows(SAMPLE_CSV);
    const { movements } = parseRecibosVerdesRows(rows);

    const config = {
      diario: 3,
      descritivo: 2,
      tipoDescr: "CV",
      contaBase: "72112",
      contaIva: "2433112",
      contaRetencao: "2422",
      contaPago: "111",
    };

    const lines = buildRecibosVerdesLines(movements, config);

    // 5 recibos: 3 sem retenção (3 linhas cada = 9) + 2 com retenção (4 linhas cada = 8) = 17 linhas
    expect(lines).toHaveLength(17);

    // Recibo 403 com nome de 65 caracteres deve ser truncado para <= 45 caracteres (limite Microdigital)
    const lines403 = lines.filter((l) => l.documento === 403);
    expect(lines403).toHaveLength(4);
    expect(lines403[0].description.length).toBeLessThanOrEqual(MAX_MICRODIGITAL_DESCRITIVO_LEN);

    const totalDeb = lines.reduce((s, l) => s + l.debito, 0);
    const totalCred = lines.reduce((s, l) => s + l.credito, 0);
    expect(Math.abs(totalDeb - totalCred)).toBeLessThan(0.005);

    // Verificar o recibo 411 (com retenção IRS)
    const lines411 = lines.filter((l) => l.documento === 411);
    expect(lines411).toHaveLength(4);
    expect(lines411[0]).toMatchObject({ conta: 72112, debito: 0, credito: 150, nif: "", tipoDescr: "" });
    expect(lines411[1]).toMatchObject({ conta: 2433112, debito: 0, credito: 34.5, nif: "", tipoDescr: "" });
    expect(lines411[2]).toMatchObject({ conta: 2422, debito: 34.5, credito: 0, nif: "", tipoDescr: "" });
    expect(lines411[3]).toMatchObject({
      conta: 111,
      debito: 150,
      credito: 0,
      tipoDescr: "CV",
      nif: "507382315",
      pais: "P",
    });

    // Verificar o recibo 407 (sem retenção IRS -> 3 linhas)
    const lines407 = lines.filter((l) => l.documento === 407);
    expect(lines407).toHaveLength(3);
    expect(lines407[2]).toMatchObject({
      conta: 111,
      debito: 30,
      credito: 0,
      tipoDescr: "CV",
      nif: "516565753",
      pais: "P",
    });
  });

  it("gera ficheiro .xls Microdigital com exatamente 20 colunas e folha única", () => {
    const rows = parseCsvTextToRows(SAMPLE_CSV);
    const { movements } = parseRecibosVerdesRows(rows);
    const config = {
      diario: 3,
      descritivo: 2,
      tipoDescr: "CV",
      contaBase: "72112",
      contaIva: "2433112",
      contaRetencao: "2422",
      contaPago: "111",
    };

    const lines = buildRecibosVerdesLines(movements, config);
    const mdRows = toRecibosVerdesMicrodigitalRows(lines, config);
    expect(mdRows[0]).toHaveLength(20);

    const wb = buildRecibosVerdesWorkbook(lines, config);
    expect(wb.SheetNames).toEqual([MICRODIGITAL_SHEET_NAME]);
    const out = XLSX.utils.sheet_to_json(wb.Sheets[MICRODIGITAL_SHEET_NAME], { header: 1 }) as unknown[][];
    expect(out[0]).toEqual(MICRODIGITAL_HEADERS);
    expect(out).toHaveLength(lines.length + 1);
  });
});
