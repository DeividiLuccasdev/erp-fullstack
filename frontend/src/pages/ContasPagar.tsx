import { API_URL, criarChavesIdempotencia } from "../api";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

type ContaPagar = {
  id: string;
  protocolo: string;
  numeroNota: string;
  fornecedorCnpj: string;
  fornecedorNome: string;
  valor: string;
  vencimento: string;
  status: "PENDENTE" | "PAGA" | "CANCELADA";
  origem: "MANUAL" | "RPA";
};

function formatarCnpj(valor: string) {
  return valor
    .replace(/\D/g, "")
    .slice(0, 14)
    .replace(/^(\d{2})(\d)/, "$1.$2")
    .replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d)/, ".$1/$2")
    .replace(/(\d{4})(\d)/, "$1-$2");
}

function formatarMoeda(valor: string) {
  return Number(valor).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// A data vem como "2026-12-20T00:00:00.000Z": mostra o dia sem fuso
function formatarData(valor: string) {
  const [ano, mes, dia] = valor.slice(0, 10).split("-");
  return `${dia}/${mes}/${ano}`;
}

const COR_STATUS = {
  PENDENTE: "text-amber-400",
  PAGA: "text-green-400",
  CANCELADA: "text-red-400",
};

const CAMPO =
  "bg-slate-800 border border-slate-700 rounded-lg px-4 py-3 text-white outline-none focus:border-cyan-500";

function ContasPagar() {
  const [contas, setContas] = useState<ContaPagar[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [protocolo, setProtocolo] = useState("");
  const [mostrarFormulario, setMostrarFormulario] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const [numeroNota, setNumeroNota] = useState("");
  const [cnpj, setCnpj] = useState("");
  const [fornecedor, setFornecedor] = useState("");
  const [valor, setValor] = useState("");
  const [vencimento, setVencimento] = useState("");

  // Uma Idempotency-Key por lançamento/pagamento; reaproveitada se a mesma
  // ação for reenviada sem resposta (duplo clique, queda de rede, erro 5xx)
  const [chaves] = useState(criarChavesIdempotencia);

  const token = localStorage.getItem("token");
  const usuario = JSON.parse(localStorage.getItem("usuario") || "{}");

  async function carregarContas() {
    try {
      setCarregando(true);
      const resposta = await fetch(`${API_URL}/api/contas-pagar`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!resposta.ok) throw new Error();

      setContas(await resposta.json());
    } catch {
      setErro("Não foi possível carregar as contas a pagar.");
    } finally {
      setCarregando(false);
    }
  }

  useEffect(() => {
    carregarContas();
  }, []);

  function abrirFormulario() {
    setNumeroNota("");
    setCnpj("");
    setFornecedor("");
    setValor("");
    setVencimento("");
    setErro("");
    setProtocolo("");
    setMostrarFormulario(true);
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro("");
    setProtocolo("");
    setSalvando(true);

    const corpo = JSON.stringify({
      numeroNota,
      fornecedorCnpj: cnpj,
      fornecedorNome: fornecedor,
      valor,
      vencimento,
    });

    try {
      const resposta = await fetch(`${API_URL}/api/contas-pagar`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": chaves.para(`lancar:${corpo}`),
        },
        body: corpo,
      });

      chaves.respondeu(resposta.status);
      const dados = await resposta.json();

      if (!resposta.ok) {
        setErro(dados.erro || "Não foi possível lançar a conta.");
        return;
      }

      setProtocolo(dados.protocolo);
      setMostrarFormulario(false);
      await carregarContas();
    } catch {
      setErro("Não foi possível conectar ao servidor.");
    } finally {
      setSalvando(false);
    }
  }

  async function mudarStatus(conta: ContaPagar, acao: "pagar" | "cancelar") {
    const texto = acao === "pagar" ? "marcar como paga" : "cancelar";

    if (!window.confirm(`Deseja ${texto} a nota ${conta.numeroNota} de ${conta.fornecedorNome}?`)) {
      return;
    }

    let resposta: Response;

    try {
      resposta = await fetch(`${API_URL}/api/contas-pagar/${conta.id}/${acao}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": chaves.para(`${acao}:${conta.id}`),
        },
      });
    } catch {
      setErro("Não foi possível conectar ao servidor. Tente de novo.");
      return;
    }

    chaves.respondeu(resposta.status);

    if (!resposta.ok) {
      const dados = await resposta.json().catch(() => ({}));
      setErro(dados.erro || "Não foi possível atualizar a conta.");
      return;
    }

    await carregarContas();
  }

  const totalPendente = contas
    .filter((c) => c.status === "PENDENTE")
    .reduce((soma, c) => soma + Number(c.valor), 0);

  return (
    <div>
      <div className="flex flex-wrap gap-4 items-center justify-between mb-8">
        <div>
          <h1 className="text-3xl font-bold text-white">Contas a Pagar</h1>
          <p className="text-slate-400 mt-1">
            Faturas de fornecedores · pendente:{" "}
            <span className="text-amber-400 font-semibold">
              {formatarMoeda(String(totalPendente))}
            </span>
          </p>
        </div>

        <button
          id="nova-conta"
          onClick={abrirFormulario}
          className="bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold px-5 py-3 rounded-lg"
        >
          + Nova Conta
        </button>
      </div>

      {protocolo && (
        <div className="bg-green-950 border border-green-800 text-green-300 p-4 rounded-lg mb-5">
          Conta lançada. Protocolo: <strong id="protocolo">{protocolo}</strong>
        </div>
      )}

      {mostrarFormulario && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 mb-8">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-xl font-bold text-white">Nova Conta a Pagar</h2>
            <button onClick={() => setMostrarFormulario(false)} className="text-slate-400 hover:text-white">
              Fechar
            </button>
          </div>

          <form onSubmit={salvar} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <input id="numero_nota" placeholder="Número da nota" value={numeroNota}
              onChange={(e) => setNumeroNota(e.target.value)} required className={CAMPO} />
            <input id="cnpj" placeholder="CNPJ do fornecedor" value={cnpj}
              onChange={(e) => setCnpj(formatarCnpj(e.target.value))} required maxLength={18} className={CAMPO} />
            <input id="razao_social" placeholder="Razão social do fornecedor" value={fornecedor}
              onChange={(e) => setFornecedor(e.target.value)} required className={CAMPO} />
            <input id="valor" placeholder="Valor (ex.: 1.234,56)" value={valor} inputMode="decimal"
              onChange={(e) => setValor(e.target.value)} required className={CAMPO} />
            <label className="flex flex-col gap-1 text-sm text-slate-400">
              Vencimento
              <input id="vencimento" type="date" value={vencimento}
                onChange={(e) => setVencimento(e.target.value)} required className={CAMPO} />
            </label>
            <button id="salvar" type="submit" disabled={salvando}
              className="bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-semibold rounded-lg px-5 py-3 self-end">
              {salvando ? "Salvando..." : "Lançar Conta"}
            </button>
          </form>
        </div>
      )}

      {erro && (
        <div className="alerta-erro bg-red-950 border border-red-800 text-red-300 p-4 rounded-lg mb-5">
          {erro}
        </div>
      )}

      {carregando ? (
        <p className="text-slate-400">Carregando contas...</p>
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-800">
              <tr className="text-left text-slate-300">
                <th className="p-4">Protocolo</th>
                <th className="p-4">Nota</th>
                <th className="p-4">Fornecedor</th>
                <th className="p-4">CNPJ</th>
                <th className="p-4">Valor</th>
                <th className="p-4">Vencimento</th>
                <th className="p-4">Status</th>
                <th className="p-4">Origem</th>
                <th className="p-4">Ações</th>
              </tr>
            </thead>
            <tbody>
              {contas.length === 0 && (
                <tr>
                  <td colSpan={9} className="p-6 text-center text-slate-500">
                    Nenhuma conta a pagar lançada.
                  </td>
                </tr>
              )}
              {contas.map((conta) => (
                <tr key={conta.id} className="border-t border-slate-800 text-slate-200 hover:bg-slate-800/40">
                  <td className="p-4 font-mono text-sm">{conta.protocolo}</td>
                  <td className="p-4">{conta.numeroNota}</td>
                  <td className="p-4 font-medium">{conta.fornecedorNome}</td>
                  <td className="p-4 whitespace-nowrap">{formatarCnpj(conta.fornecedorCnpj)}</td>
                  <td className="p-4 whitespace-nowrap">{formatarMoeda(conta.valor)}</td>
                  <td className="p-4">{formatarData(conta.vencimento)}</td>
                  <td className={`p-4 ${COR_STATUS[conta.status]}`}>{conta.status}</td>
                  <td className="p-4">
                    {conta.origem === "RPA" ? (
                      <span className="text-xs bg-cyan-500/10 text-cyan-400 px-2 py-1 rounded">Robô</span>
                    ) : (
                      <span className="text-xs text-slate-400">Manual</span>
                    )}
                  </td>
                  <td className="p-4">
                    {conta.status === "PENDENTE" && (
                      <div className="flex gap-2">
                        <button onClick={() => mudarStatus(conta, "pagar")}
                          className="bg-green-600 hover:bg-green-500 text-white px-3 py-2 rounded-lg text-sm">
                          Pagar
                        </button>
                        {usuario.perfil === "ADMIN" && (
                          <button onClick={() => mudarStatus(conta, "cancelar")}
                            className="bg-red-600 hover:bg-red-500 text-white px-3 py-2 rounded-lg text-sm">
                            Cancelar
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ContasPagar;
