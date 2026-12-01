import { Router } from "express";

import {
  autenticarToken,
  autorizarPerfil,
} from "../middlewares/auth.js";
import type { RequestAutenticada } from "../middlewares/auth.js";

import { prisma } from "../config/prisma.js";
import { cnpjValido, somenteDigitos } from "../lib/cnpj.js";
import { ErroHttp, responderErro } from "../lib/erros.js";
import { enviarResposta, executarIdempotente } from "../lib/idempotencia.js";
import type { Tx } from "../lib/transacao.js";

const router = Router();

const STATUS = ["PENDENTE", "PAGA", "CANCELADA"] as const;
const ORIGENS = ["MANUAL", "RPA"] as const;

// "1.234,56", "1234.56" e 1234.56 viram "1234.56"; o resto é inválido
function normalizarValor(valor: unknown): string | null {
  if (typeof valor === "number") {
    return Number.isFinite(valor) ? valor.toFixed(2) : null;
  }

  if (typeof valor !== "string") {
    return null;
  }

  const texto = valor.trim();
  const decimal = texto.includes(",")
    ? texto.replace(/\./g, "").replace(",", ".")
    : texto;

  if (!/^\d+(\.\d{1,2})?$/.test(decimal)) {
    return null;
  }

  return Number(decimal).toFixed(2);
}

// Aceita só AAAA-MM-DD de uma data que existe no calendário
function normalizarData(valor: unknown): Date | null {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    return null;
  }

  const data = new Date(`${valor}T00:00:00.000Z`);

  return !Number.isNaN(data.getTime()) && data.toISOString().startsWith(valor)
    ? data
    : null;
}

export function formatarProtocolo(numero: number) {
  return `CP-${String(numero).padStart(6, "0")}`;
}

function comProtocolo<T extends { numero: number }>(conta: T) {
  return { ...conta, protocolo: formatarProtocolo(conta.numero) };
}

// ========================================
// LANÇAR CONTA A PAGAR
// POST /api/contas-pagar
// Aceita o cabeçalho Idempotency-Key: o robô RPA e a tela reenviam com a
// mesma chave após timeout, e a conta não é lançada duas vezes
// ========================================

router.post("/", autenticarToken, async (req, res) => {
  try {
    const {
      numeroNota,
      fornecedorCnpj,
      fornecedorNome,
      valor,
      vencimento,
      origem,
      observacao,
    } = req.body ?? {};

    const nota = typeof numeroNota === "string" || typeof numeroNota === "number"
      ? String(numeroNota).trim()
      : "";
    const cnpj = somenteDigitos(fornecedorCnpj);
    const nome = typeof fornecedorNome === "string" ? fornecedorNome.trim() : "";
    const valorNormalizado = normalizarValor(valor);
    const dataVencimento = normalizarData(vencimento);

    const problemas: string[] = [];

    if (!nota) problemas.push("número da nota é obrigatório");
    if (!cnpjValido(cnpj)) problemas.push("CNPJ do fornecedor inválido");
    if (!nome) problemas.push("nome do fornecedor é obrigatório");
    if (!valorNormalizado || Number(valorNormalizado) <= 0) {
      problemas.push("valor deve ser maior que zero");
    }
    if (!dataVencimento) problemas.push("vencimento deve estar no formato AAAA-MM-DD");
    if (origem !== undefined && !ORIGENS.includes(origem)) {
      problemas.push("origem deve ser MANUAL ou RPA");
    }

    if (problemas.length) {
      throw new ErroHttp(400, `Dados inválidos: ${problemas.join("; ")}.`, {
        problemas,
      });
    }

    const requisicao = req as RequestAutenticada;

    const resposta = await executarIdempotente(requisicao, async (tx) => {
      // Sem consultar antes: o índice único (CNPJ + nota) decide e responde
      // 409, o que também vale para dois lançamentos simultâneos
      const conta = await tx.contaPagar.create({
        data: {
          numeroNota: nota,
          fornecedorCnpj: cnpj,
          fornecedorNome: nome,
          valor: valorNormalizado!,
          vencimento: dataVencimento!,
          origem: origem ?? "MANUAL",
          observacao: typeof observacao === "string" && observacao.trim()
            ? observacao.trim()
            : null,
          usuarioId: requisicao.usuario!.usuarioId,
        },
      });

      return { status: 201, corpo: comProtocolo(conta) };
    });

    return enviarResposta(res, resposta);

  } catch (erro) {
    return responderErro(res, erro, "Erro interno ao lançar conta a pagar.", {
      unico: "Nota duplicada: esta nota deste fornecedor já foi lançada.",
    });
  }
});

// ========================================
// LISTAR CONTAS A PAGAR
// GET /api/contas-pagar?status=PENDENTE
// ========================================

router.get("/", autenticarToken, async (req, res) => {
  try {
    const status = typeof req.query.status === "string"
      ? req.query.status.toUpperCase()
      : undefined;

    if (status && !STATUS.includes(status as (typeof STATUS)[number])) {
      return res.status(400).json({
        erro: "Status inválido. Use PENDENTE, PAGA ou CANCELADA.",
      });
    }

    const contas = await prisma.contaPagar.findMany({
      where: status ? { status: status as (typeof STATUS)[number] } : {},
      orderBy: [{ vencimento: "asc" }, { numero: "asc" }],
    });

    return res.status(200).json(contas.map(comProtocolo));

  } catch (erro) {
    return responderErro(res, erro, "Erro interno ao listar contas a pagar.");
  }
});

// ========================================
// MARCAR COMO PAGA / CANCELAR
// PATCH /api/contas-pagar/:id/pagar
// PATCH /api/contas-pagar/:id/cancelar (somente ADMIN)
// Ambas aceitam Idempotency-Key: repetir o mesmo pagamento devolve a
// resposta original (200) em vez de 409 "já está paga"
// ========================================

async function mudarStatus(tx: Tx, id: string, novo: "PAGA" | "CANCELADA") {
  // updateMany com filtro de status: só muda se ainda estiver PENDENTE,
  // sem janela entre conferir e gravar. Pagamentos simultâneos da mesma
  // conta: a linha fica travada e só o primeiro encontra PENDENTE
  const resultado = await tx.contaPagar.updateMany({
    where: { id, status: "PENDENTE" },
    data: novo === "PAGA"
      ? { status: "PAGA", pagaEm: new Date() }
      : { status: "CANCELADA", canceladaEm: new Date() },
  });

  if (resultado.count === 0) {
    const conta = await tx.contaPagar.findUnique({ where: { id } });

    if (!conta) {
      throw new ErroHttp(404, "Conta a pagar não encontrada.");
    }

    throw new ErroHttp(409, `Esta conta já está ${conta.status.toLowerCase()}.`);
  }

  return {
    status: 200,
    corpo: comProtocolo(await tx.contaPagar.findUniqueOrThrow({ where: { id } })),
  };
}

router.patch("/:id/pagar", autenticarToken, async (req, res) => {
  try {
    const resposta = await executarIdempotente(req as RequestAutenticada, (tx) =>
      mudarStatus(tx, String(req.params.id), "PAGA"));

    return enviarResposta(res, resposta);
  } catch (erro) {
    return responderErro(res, erro, "Erro interno ao registrar pagamento.");
  }
});

router.patch(
  "/:id/cancelar",
  autenticarToken,
  autorizarPerfil("ADMIN"),
  async (req, res) => {
    try {
      const resposta = await executarIdempotente(req as RequestAutenticada, (tx) =>
        mudarStatus(tx, String(req.params.id), "CANCELADA"));

      return enviarResposta(res, resposta);
    } catch (erro) {
      return responderErro(res, erro, "Erro interno ao cancelar conta a pagar.");
    }
  }
);

export default router;
