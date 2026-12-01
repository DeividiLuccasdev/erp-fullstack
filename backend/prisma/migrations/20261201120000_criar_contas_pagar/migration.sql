-- CreateEnum
CREATE TYPE "StatusContaPagar" AS ENUM ('PENDENTE', 'PAGA', 'CANCELADA');

-- CreateEnum
CREATE TYPE "OrigemContaPagar" AS ENUM ('MANUAL', 'RPA');

-- CreateTable
CREATE TABLE "ContaPagar" (
    "id" TEXT NOT NULL,
    "numero" SERIAL NOT NULL,
    "numeroNota" TEXT NOT NULL,
    "fornecedorCnpj" TEXT NOT NULL,
    "fornecedorNome" TEXT NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "vencimento" DATE NOT NULL,
    "status" "StatusContaPagar" NOT NULL DEFAULT 'PENDENTE',
    "origem" "OrigemContaPagar" NOT NULL DEFAULT 'MANUAL',
    "observacao" TEXT,
    "usuarioId" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    "pagaEm" TIMESTAMP(3),
    "canceladaEm" TIMESTAMP(3),

    CONSTRAINT "ContaPagar_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContaPagar_numero_key" ON "ContaPagar"("numero");

-- CreateIndex
CREATE INDEX "ContaPagar_status_vencimento_idx" ON "ContaPagar"("status", "vencimento");

-- CreateIndex
CREATE INDEX "ContaPagar_usuarioId_idx" ON "ContaPagar"("usuarioId");

-- CreateIndex
CREATE UNIQUE INDEX "ContaPagar_fornecedorCnpj_numeroNota_key" ON "ContaPagar"("fornecedorCnpj", "numeroNota");

-- AddForeignKey
ALTER TABLE "ContaPagar" ADD CONSTRAINT "ContaPagar_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Invariantes garantidas pelo banco
ALTER TABLE "ContaPagar" ADD CONSTRAINT "ContaPagar_valor_positivo" CHECK ("valor" > 0);
ALTER TABLE "ContaPagar" ADD CONSTRAINT "ContaPagar_cnpj_14_digitos" CHECK ("fornecedorCnpj" ~ '^[0-9]{14}$');
