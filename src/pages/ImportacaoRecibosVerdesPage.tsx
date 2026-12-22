import { useEffect, useMemo, useState } from "react";
import {
  FileCheck2,
  Upload,
  FileCheck,
  Trash2,
  Download,
  CheckCircle2,
  AlertTriangle,
  Settings2,
  ListOrdered,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { MICRODIGITAL_FILE_NAME } from "@/lib/bankImport";
import {
  DEFAULT_RECIBOS_VERDES_ACCOUNTS,
  ReciboVerdeMovement,
  ReciboVerdeParseIssue,
  buildRecibosVerdesLines,
  downloadRecibosVerdesFile,
  parseRecibosVerdesRows,
  readRecibosVerdesFile,
} from "@/lib/recibosVerdesImport";

const CONFIG_KEY = "interconta.recibosVerdesImport.config";

const eur = (n: number) =>
  n.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const pad2 = (n: number) => String(n).padStart(2, "0");

interface StoredConfig {
  diario: string;
  descritivo: string;
  tipoDescr: string;
  textoDescritivo: string;
  contaBase: string;
  contaIva: string;
  contaRetencao: string;
  contaPago: string;
}

const INITIAL_CONFIG: StoredConfig = {
  diario: "",
  descritivo: "",
  tipoDescr: DEFAULT_RECIBOS_VERDES_ACCOUNTS.tipoDescr,
  textoDescritivo: "",
  contaBase: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaBase,
  contaIva: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaIva,
  contaRetencao: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaRetencao,
  contaPago: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaPago,
};

function loadConfig(): StoredConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = { ...INITIAL_CONFIG, ...JSON.parse(raw) };
      // Migrar antigo valor por defeito "FR" para "CV" (Clientes Vendas no Microdigital)
      if (parsed.tipoDescr === "FR") {
        parsed.tipoDescr = "CV";
      }
      return parsed;
    }
  } catch {
    // ignorar
  }
  return INITIAL_CONFIG;
}

export default function ImportacaoRecibosVerdesPage() {
  const [file, setFile] = useState<File | null>(null);
  const [movements, setMovements] = useState<ReciboVerdeMovement[]>([]);
  const [issues, setIssues] = useState<ReciboVerdeParseIssue[]>([]);
  const [cfg, setCfg] = useState<StoredConfig>(() => loadConfig());
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  }, [cfg]);

  const updateField = (key: keyof StoredConfig, value: string) => {
    setCfg((prev) => ({ ...prev, [key]: value }));
  };

  const resetDefaultAccounts = () => {
    setCfg((prev) => ({
      ...prev,
      contaBase: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaBase,
      contaIva: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaIva,
      contaRetencao: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaRetencao,
      contaPago: DEFAULT_RECIBOS_VERDES_ACCOUNTS.contaPago,
      tipoDescr: DEFAULT_RECIBOS_VERDES_ACCOUNTS.tipoDescr,
    }));
    toast.success("Contas padrão repostas (72112 / 2433112 / 2422 / 111).");
  };

  const diarioNum = /^\d+$/.test(cfg.diario.trim()) ? Number(cfg.diario.trim()) : null;
  const descritivoNum = /^\d+$/.test(cfg.descritivo.trim()) ? Number(cfg.descritivo.trim()) : null;
  const accountsOk =
    cfg.contaBase.trim().length > 0 &&
    cfg.contaIva.trim().length > 0 &&
    cfg.contaRetencao.trim().length > 0 &&
    cfg.contaPago.trim().length > 0;
  const configOk = diarioNum !== null && diarioNum > 0 && descritivoNum !== null && accountsOk;

  const lines = useMemo(
    () =>
      configOk
        ? buildRecibosVerdesLines(movements, {
            diario: diarioNum!,
            descritivo: descritivoNum!,
            tipoDescr: cfg.tipoDescr || "CV",
            textoDescritivo: cfg.textoDescritivo,
            contaBase: cfg.contaBase.trim(),
            contaIva: cfg.contaIva.trim(),
            contaRetencao: cfg.contaRetencao.trim(),
            contaPago: cfg.contaPago.trim(),
          })
        : [],
    [movements, configOk, diarioNum, descritivoNum, cfg]
  );

  const totals = useMemo(() => {
    const debito = lines.reduce((s, l) => s + l.debito, 0);
    const credito = lines.reduce((s, l) => s + l.credito, 0);
    const base = movements.reduce((s, m) => s + m.base, 0);
    const iva = movements.reduce((s, m) => s + m.iva, 0);
    const irs = movements.reduce((s, m) => s + m.irs, 0);
    const pago = movements.reduce((s, m) => s + m.total, 0);
    const meses = new Set(movements.map((m) => `${m.year}-${m.month}`)).size;
    return {
      debito,
      credito,
      base,
      iva,
      irs,
      pago,
      meses,
      balanced: Math.abs(debito - credito) < 0.005,
    };
  }, [lines, movements]);

  const anuladosCount = useMemo(() => issues.filter((i) => i.type === "anulado").length, [issues]);

  const handleFile = async (f: File) => {
    if (!/\.(xlsx|xls|csv)$/i.test(f.name)) {
      toast.error("Formato não suportado. Use um ficheiro .csv, .xlsx ou .xls.");
      return;
    }
    try {
      const rows = await readRecibosVerdesFile(f);
      const res = parseRecibosVerdesRows(rows);
      if (res.movements.length === 0) {
        toast.error("Não foram encontrados Recibos Verdes emitidos válidos no ficheiro.");
        setIssues(res.issues);
        return;
      }
      setFile(f);
      setMovements(res.movements);
      setIssues(res.issues);
      const anulMsg = res.issues.filter((i) => i.type === "anulado").length;
      toast.success(
        `${res.movements.length} recibos lidos com sucesso${anulMsg > 0 ? ` (${anulMsg} anulado(s) ignorado(s))` : ""}.`
      );
    } catch (err: any) {
      console.error(err);
      toast.error("Erro ao ler o ficheiro: " + (err?.message || err));
    }
  };

  const clearFile = () => {
    setFile(null);
    setMovements([]);
    setIssues([]);
  };

  const handleDownload = () => {
    if (!configOk) {
      toast.error("Indique o Diário, o Código do Descritivo e as contas contabilísticas.");
      return;
    }
    if (!totals.balanced) {
      toast.error("Os movimentos não estão balanceados.");
      return;
    }
    downloadRecibosVerdesFile(lines, {
      diario: diarioNum!,
      descritivo: descritivoNum!,
      tipoDescr: cfg.tipoDescr || "CV",
      textoDescritivo: cfg.textoDescritivo,
      contaBase: cfg.contaBase.trim(),
      contaIva: cfg.contaIva.trim(),
      contaRetencao: cfg.contaRetencao.trim(),
      contaPago: cfg.contaPago.trim(),
    });
    toast.success(`Ficheiro ${MICRODIGITAL_FILE_NAME} gerado com ${lines.length} linhas.`);
  };

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Cabeçalho */}
      <div className="flex items-center gap-3 border-b border-border pb-5">
        <div className="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-sm">
          <FileCheck2 className="w-5 h-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Importação Recibos Verdes</h1>
          <p className="text-sm text-muted-foreground">
            Converte o ficheiro de Recibos Verdes (AT / SIRE) no ficheiro de importação da contabilidade Microdigital,
            com Base, IVA, Retenção IRS, Pagamento e NIF do adquirente.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* CARD: FICHEIRO DE RECIBOS VERDES */}
        <div className="elevated-card rounded-2xl p-6 border border-border flex flex-col justify-between h-full">
          <div>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-9 h-9 rounded-lg bg-emerald-500/15 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <Upload className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-semibold text-base text-foreground">Recibos Verdes (CSV / Excel AT)</h2>
                <p className="text-xs text-muted-foreground">
                  Colunas: Referência · Situação · Data Emissão · NIF Adquirente · Base · IVA · IRS · Total
                </p>
              </div>
            </div>

            <input
              id="rv-file-input"
              type="file"
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.[0]) handleFile(e.target.files[0]);
                e.target.value = "";
              }}
            />

            {!file ? (
              <div
                id="rv-file-dropzone"
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]);
                }}
                onClick={() => document.getElementById("rv-file-input")?.click()}
                className={`border-2 border-dashed transition-all rounded-xl p-6 text-center flex flex-col items-center justify-center cursor-pointer h-[220px] ${
                  isDragging
                    ? "border-emerald-500 bg-emerald-500/5"
                    : "border-border/80 hover:border-emerald-500/50 hover:bg-emerald-500/5"
                }`}
              >
                <Upload className="w-10 h-10 text-muted-foreground mb-3" />
                <p className="text-sm font-medium text-foreground">Arraste o ficheiro de Recibos Verdes para aqui</p>
                <p className="text-xs text-muted-foreground mt-1">ou clique para selecionar (.csv, .xlsx, .xls)</p>
              </div>
            ) : (
              <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-4 flex items-center justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <FileCheck className="w-8 h-8 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">{file.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {(file.size / 1024).toFixed(1)} KB • {movements.length} recibos emitidos
                      {anuladosCount > 0 ? ` • ${anuladosCount} anulado(s) ignorado(s)` : ""}
                    </p>
                  </div>
                </div>
                <Button
                  id="rv-file-remove"
                  variant="ghost"
                  size="icon"
                  onClick={clearFile}
                  className="text-muted-foreground hover:text-destructive"
                  title="Remover ficheiro"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            )}
          </div>

          {file && (
            <div className="mt-4 pt-4 border-t border-border/60 text-xs text-muted-foreground grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div>
                Base (Créd.): <span className="font-semibold text-foreground">{eur(totals.base)}</span>
              </div>
              <div>
                IVA (Créd.): <span className="font-semibold text-foreground">{eur(totals.iva)}</span>
              </div>
              <div>
                Retenção (Déb.): <span className="font-semibold text-foreground">{eur(totals.irs)}</span>
              </div>
              <div>
                Pago (Déb.): <span className="font-semibold text-foreground">{eur(totals.pago)}</span>
              </div>
              <div>
                Meses: <span className="font-semibold text-foreground">{totals.meses}</span>
              </div>
              <div>
                Linhas a gerar: <span className="font-semibold text-foreground">{lines.length}</span>
              </div>
            </div>
          )}
        </div>

        {/* CARD: CONFIGURAÇÃO DE DIÁRIO E CONTAS */}
        <div className="elevated-card rounded-2xl p-6 border border-border flex flex-col justify-between h-full">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-info/20 flex items-center justify-center text-info">
                  <Settings2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-semibold text-base text-foreground">Diário e Contas Contabilísticas</h2>
                  <p className="text-xs text-muted-foreground">
                    Contas predefinidas (editáveis por empresa, guardadas neste computador)
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={resetDefaultAccounts}
                className="text-xs text-muted-foreground hover:text-foreground gap-1 h-8 px-2"
                title="Repor contas padrão"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Padrão
              </Button>
            </div>

            {/* Diário, Código Descritivo, Tipo Documento */}
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label htmlFor="rv-diario" className="text-xs">
                  Diário
                </Label>
                <Input
                  id="rv-diario"
                  inputMode="numeric"
                  placeholder="ex: 3"
                  value={cfg.diario}
                  onChange={(e) => updateField("diario", e.target.value.replace(/\D/g, ""))}
                  className="h-10 text-sm font-semibold"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rv-descritivo" className="text-xs">
                  Cód. Descritivo
                </Label>
                <Input
                  id="rv-descritivo"
                  inputMode="numeric"
                  placeholder="ex: 2"
                  value={cfg.descritivo}
                  onChange={(e) => updateField("descritivo", e.target.value.replace(/\D/g, ""))}
                  className="h-10 text-sm font-semibold"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rv-tipodescr" className="text-xs">
                  Tipo Doc (CTIPODESCR)
                </Label>
                <Input
                  id="rv-tipodescr"
                  placeholder="CV"
                  value={cfg.tipoDescr}
                  onChange={(e) => updateField("tipoDescr", e.target.value.toUpperCase().slice(0, 6))}
                  className="h-10 text-sm font-semibold uppercase"
                />
              </div>
            </div>

            {/* 4 Contas Contabilísticas */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
              <div className="space-y-1">
                <Label htmlFor="rv-conta-base" className="text-xs">
                  Base <span className="text-emerald-600 dark:text-emerald-400 font-semibold">(Crédito)</span>
                </Label>
                <Input
                  id="rv-conta-base"
                  inputMode="numeric"
                  value={cfg.contaBase}
                  onChange={(e) => updateField("contaBase", e.target.value.replace(/\s/g, ""))}
                  className="h-10 font-mono text-sm font-semibold"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rv-conta-iva" className="text-xs">
                  IVA <span className="text-emerald-600 dark:text-emerald-400 font-semibold">(Crédito)</span>
                </Label>
                <Input
                  id="rv-conta-iva"
                  inputMode="numeric"
                  value={cfg.contaIva}
                  onChange={(e) => updateField("contaIva", e.target.value.replace(/\s/g, ""))}
                  className="h-10 font-mono text-sm font-semibold"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rv-conta-retencao" className="text-xs">
                  Retenção <span className="text-blue-600 dark:text-blue-400 font-semibold">(Débito)</span>
                </Label>
                <Input
                  id="rv-conta-retencao"
                  inputMode="numeric"
                  value={cfg.contaRetencao}
                  onChange={(e) => updateField("contaRetencao", e.target.value.replace(/\s/g, ""))}
                  className="h-10 font-mono text-sm font-semibold"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="rv-conta-pago" className="text-xs">
                  Pago <span className="text-blue-600 dark:text-blue-400 font-semibold">(Débito)</span>
                </Label>
                <Input
                  id="rv-conta-pago"
                  inputMode="numeric"
                  value={cfg.contaPago}
                  onChange={(e) => updateField("contaPago", e.target.value.replace(/\s/g, ""))}
                  className="h-10 font-mono text-sm font-semibold"
                />
              </div>
            </div>

            {/* Descritivo opcional */}
            <div className="space-y-1">
              <Label htmlFor="rv-texto-desc" className="text-xs">
                Texto Descritivo (opcional — se vazio usa o Nome do Adquirente)
              </Label>
              <Input
                id="rv-texto-desc"
                placeholder="ex: FATURA-RECIBO (deixe vazio para usar o nome do cliente)"
                value={cfg.textoDescritivo}
                onChange={(e) => updateField("textoDescritivo", e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div className="rounded-xl bg-muted/50 border border-border/60 p-3 text-xs text-muted-foreground space-y-1">
              <p className="flex items-center gap-1.5 font-semibold text-foreground">
                <ListOrdered className="w-3.5 h-3.5" /> Estrutura Microdigital (20 colunas)
              </p>
              <p>
                Numeração <span className="font-mono font-semibold text-foreground">{diarioNum ?? "3"}11001…</span>{" "}
                com <span className="font-mono font-semibold text-foreground">CTIPODESCR</span>,{" "}
                <span className="font-mono font-semibold text-foreground">CCONTRIBUINTE</span> (NIF) e{" "}
                <span className="font-mono font-semibold text-foreground">CPAIS</span> preenchidos na linha de pagamento ({cfg.contaPago || "111"}).
              </p>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-border/60">
            {configOk ? (
              <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-success" /> Diário {diarioNum} · Descritivo {descritivoNum} ·
                Contas {cfg.contaBase} / {cfg.contaIva} / {cfg.contaRetencao} / {cfg.contaPago}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-warning" /> Preencha o Diário, o Código do Descritivo e as 4 contas
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Avisos / Anulados */}
      {issues.length > 0 && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs space-y-1">
          <p className="font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" /> {issues.length} registo(s) ignorado(s) ou com aviso
          </p>
          {issues.slice(0, 12).map((i, idx) => (
            <p key={`${i.sourceRow}-${idx}`} className="text-muted-foreground">
              Linha {i.sourceRow}: {i.message}
            </p>
          ))}
        </div>
      )}

      {/* Barra de ação */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 elevated-card rounded-2xl p-4 border border-border">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {lines.length > 0 ? (
            <>
              <Badge variant="outline" className="font-semibold">
                {movements.length} recibos · {lines.length} linhas
              </Badge>
              <Badge variant="outline">Débito {eur(totals.debito)}</Badge>
              <Badge variant="outline">Crédito {eur(totals.credito)}</Badge>
              <Badge
                className={
                  totals.balanced
                    ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border-emerald-600/30"
                    : "bg-destructive/15 text-destructive border-destructive/30"
                }
              >
                {totals.balanced ? "Balanceado" : "Não balanceado"}
              </Badge>
            </>
          ) : (
            <span className="text-muted-foreground">
              Carregue o ficheiro de Recibos Verdes e indique o Diário e o Descritivo para gerar o ficheiro.
            </span>
          )}
        </div>
        <Button
          id="rv-download"
          onClick={handleDownload}
          disabled={lines.length === 0 || !totals.balanced}
          className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold gap-2 h-10 px-5 shadow-md"
        >
          <Download className="w-4 h-4" /> Descarregar ficheiro de importação (.xls)
        </Button>
      </div>

      {/* Pré-visualização */}
      {lines.length > 0 && (
        <div className="elevated-card rounded-2xl border border-border overflow-hidden">
          <div className="px-4 py-3 border-b border-border text-sm font-semibold text-foreground">
            Pré-visualização do ficheiro de importação
          </div>
          <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-muted/80 text-muted-foreground font-semibold sticky top-0">
                <tr>
                  {[
                    "Diário",
                    "Data",
                    "Nº Interno",
                    "Nº Doc",
                    "Conta",
                    "Débito",
                    "Crédito",
                    "Tipo",
                    "NIF",
                    "País",
                    "Descritivo",
                  ].map((h) => (
                    <th
                      key={h}
                      className={`py-2.5 px-3 text-left ${h === "Débito" || h === "Crédito" ? "text-right" : ""}`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr
                    key={i}
                    className={`${l.movementIndex % 2 === 0 ? "bg-card" : "bg-muted/40"} ${
                      l.role === "pago" ? "border-b border-border/70" : ""
                    }`}
                  >
                    <td className="py-1.5 px-3">{diarioNum}</td>
                    <td className="py-1.5 px-3 font-mono whitespace-nowrap">
                      {pad2(l.day)}/{pad2(l.month)}/{l.year}
                    </td>
                    <td className="py-1.5 px-3 font-mono font-semibold">{l.numero}</td>
                    <td className="py-1.5 px-3 font-mono">{l.documento}</td>
                    <td className="py-1.5 px-3 font-mono font-semibold">{l.conta}</td>
                    <td className="py-1.5 px-3 text-right font-mono">{l.debito ? eur(l.debito) : "—"}</td>
                    <td className="py-1.5 px-3 text-right font-mono">{l.credito ? eur(l.credito) : "—"}</td>
                    <td className="py-1.5 px-3 font-mono">{l.tipoDescr || "—"}</td>
                    <td className="py-1.5 px-3 font-mono">{l.nif || "—"}</td>
                    <td className="py-1.5 px-3 font-mono">{l.pais || "—"}</td>
                    <td className="py-1.5 px-3 truncate max-w-[260px]">{l.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
