import * as XLSX from "xlsx";
// @ts-expect-error -- xlsx ships cpexcel.full.mjs without TypeScript declarations
import * as cptable from "xlsx/dist/cpexcel.full.mjs";

/**
 * Inicializa a tabela de codepages (cptable) na build ESM do SheetJS (`xlsx.mjs`).
 * Sem isto, ficheiros UTF-16LE (BOM FF FE), alguns .xls antigos ou CSVs com codepage
 * lançam `TypeError: Cannot read properties of undefined (reading 'utils')` em produção.
 */
if (typeof XLSX.set_cptable === "function") {
  XLSX.set_cptable(cptable);
}
