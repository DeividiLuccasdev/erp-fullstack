import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { app, contarStatus, criarUsuario, limparBanco, prisma } from "./ajuda.ts";
import { cnpjValido } from "../src/lib/cnpj.ts";

let token: string;

// CNPJ com dígitos verificadores válidos (Banco do Brasil)
const CNPJ = "00000000000191";

const conta = {
  numeroNota: "1001",
  fornecedorCnpj: "00.000.000/0001-91",
  fornecedorNome: "BANCO DO BRASIL SA",
  valor: "1.234,56",
  vencimento: "2026-12-20",
};

beforeEach(async () => {
  await limparBanco();
  ({ token } = await criarUsuario());
});

afterAll(async () => {
  await prisma.$disconnect();
});

function post(corpo: object, tk = token) {
  return request(app)
    .post("/api/contas-pagar")
    .set("Authorization", `Bearer ${tk}`)
    .send(corpo);
}

describe("validação de CNPJ", () => {
  it("aceita CNPJ válido e recusa dígito errado ou repetido", () => {
    expect(cnpjValido(CNPJ)).toBe(true);
    expect(cnpjValido("00000000000192")).toBe(false);
    expect(cnpjValido("11111111111111")).toBe(false);
    expect(cnpjValido("123")).toBe(false);
  });
});

describe("POST /api/contas-pagar", () => {
  it("lança a conta, normaliza CNPJ e valor e devolve o protocolo", async () => {
    const resposta = await post({ ...conta, origem: "RPA" });

    expect(resposta.status).toBe(201);
    expect(resposta.body.protocolo).toMatch(/^CP-\d{6}$/);
    expect(resposta.body.fornecedorCnpj).toBe(CNPJ);
    expect(resposta.body.valor).toBe("1234.56");
    expect(resposta.body.status).toBe("PENDENTE");
    expect(resposta.body.origem).toBe("RPA");
  });

  it("exige token", async () => {
    const resposta = await request(app).post("/api/contas-pagar").send(conta);

    expect(resposta.status).toBe(401);
  });

  it("recusa dados inválidos listando todos os problemas", async () => {
    const resposta = await post({
      numeroNota: "",
      fornecedorCnpj: "00000000000192",
      fornecedorNome: "",
      valor: "0",
      vencimento: "2026-02-30",
    });

    expect(resposta.status).toBe(400);
    expect(resposta.body.problemas).toHaveLength(5);
    expect(await prisma.contaPagar.count()).toBe(0);
  });

  it("mesma nota do mesmo fornecedor (inclusive em paralelo) responde 409", async () => {
    const respostas = await Promise.all(Array.from({ length: 5 }, () => post(conta)));

    expect(contarStatus(respostas)).toEqual({ 201: 1, 409: 4 });
    expect(respostas.find((r) => r.status === 409)!.body.erro).toMatch(/duplicada/i);
    expect(await prisma.contaPagar.count()).toBe(1);
  });

  it("a mesma nota de outro fornecedor é aceita", async () => {
    await post(conta);
    const outra = await post({ ...conta, fornecedorCnpj: "33000167000101", fornecedorNome: "PETROBRAS" });

    expect(outra.status).toBe(201);
  });
});

describe("listagem e mudança de status", () => {
  it("lista por vencimento e filtra por status", async () => {
    await post({ ...conta, numeroNota: "2", vencimento: "2026-12-31" });
    await post({ ...conta, numeroNota: "1", vencimento: "2026-12-10" });

    const todas = await request(app)
      .get("/api/contas-pagar")
      .set("Authorization", `Bearer ${token}`);

    expect(todas.status).toBe(200);
    expect(todas.body.map((c: { numeroNota: string }) => c.numeroNota)).toEqual(["1", "2"]);

    const pagas = await request(app)
      .get("/api/contas-pagar?status=PAGA")
      .set("Authorization", `Bearer ${token}`);

    expect(pagas.body).toEqual([]);
  });

  it("pagar duas vezes responde 409 na segunda", async () => {
    const criada = await post(conta);
    const rota = `/api/contas-pagar/${criada.body.id}/pagar`;

    const [a, b] = await Promise.all([
      request(app).patch(rota).set("Authorization", `Bearer ${token}`),
      request(app).patch(rota).set("Authorization", `Bearer ${token}`),
    ]);

    expect(contarStatus([a, b])).toEqual({ 200: 1, 409: 1 });
  });

  it("cancelar é só do ADMIN", async () => {
    const criada = await post(conta);
    const { token: tokenOperador } = await criarUsuario("OPERADOR");

    const negado = await request(app)
      .patch(`/api/contas-pagar/${criada.body.id}/cancelar`)
      .set("Authorization", `Bearer ${tokenOperador}`);

    expect(negado.status).toBe(403);

    const ok = await request(app)
      .patch(`/api/contas-pagar/${criada.body.id}/cancelar`)
      .set("Authorization", `Bearer ${token}`);

    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("CANCELADA");
  });

  it("conta inexistente responde 404", async () => {
    const resposta = await request(app)
      .patch("/api/contas-pagar/nao-existe/pagar")
      .set("Authorization", `Bearer ${token}`);

    expect(resposta.status).toBe(404);
  });
});

describe("Idempotency-Key", () => {
  function postComChave(chave: string, corpo: object = conta) {
    return request(app)
      .post("/api/contas-pagar")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", chave)
      .send(corpo);
  }

  it("reenvio com a mesma chave devolve a resposta original sem lançar de novo", async () => {
    const primeira = await postComChave("robo-1001");
    const repetida = await postComChave("robo-1001");

    expect(primeira.status).toBe(201);
    expect(repetida.status).toBe(201);
    expect(repetida.headers["idempotent-replayed"]).toBe("true");
    expect(repetida.body.protocolo).toBe(primeira.body.protocolo);
    expect(await prisma.contaPagar.count()).toBe(1);
  });

  it("mesma chave enviada várias vezes ao mesmo tempo lança uma vez só", async () => {
    const respostas = await Promise.all(
      Array.from({ length: 5 }, () => postComChave("robo-paralelo"))
    );

    expect(contarStatus(respostas)).toEqual({ 201: 5 });
    expect(new Set(respostas.map((r) => r.body.protocolo)).size).toBe(1);
    expect(await prisma.contaPagar.count()).toBe(1);
  });

  it("mesma chave com outro corpo responde 422", async () => {
    await postComChave("robo-x");
    const outra = await postComChave("robo-x", { ...conta, numeroNota: "9999" });

    expect(outra.status).toBe(422);
    expect(await prisma.contaPagar.count()).toBe(1);
  });

  it("chave nova para a mesma nota continua sendo duplicidade (409)", async () => {
    await postComChave("a");
    const duplicada = await postComChave("b");

    expect(duplicada.status).toBe(409);
  });

  it("falha não grava a chave: corrigido, o mesmo envio pode ser refeito", async () => {
    const invalida = await postComChave("robo-retry", { ...conta, valor: "0" });
    expect(invalida.status).toBe(400);

    const ok = await postComChave("robo-retry");
    expect(ok.status).toBe(201);
  });

  it("pagamento repetido com a mesma chave devolve 200 em vez de 409", async () => {
    const criada = await post(conta);
    const rota = `/api/contas-pagar/${criada.body.id}/pagar`;
    const pagar = () =>
      request(app)
        .patch(rota)
        .set("Authorization", `Bearer ${token}`)
        .set("Idempotency-Key", "pagar-1");

    const primeira = await pagar();
    const repetida = await pagar();

    expect(primeira.status).toBe(200);
    expect(repetida.status).toBe(200);
    expect(repetida.headers["idempotent-replayed"]).toBe("true");
  });
});
