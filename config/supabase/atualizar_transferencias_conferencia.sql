-- =============================================================================
-- JPS ALMOXARIFADO - CONFERÊNCIA E ACEITE NO ALMOXARIFADO DE DESTINO (SUPABASE)
-- Adiciona colunas de conferência/divergência nos romaneios de transferência em
-- lote para que os itens só entrem no estoque de destino após conferência.
-- Script 100% idempotente: execute com segurança no SQL Editor do Supabase.
-- =============================================================================

ALTER TABLE public.transferencias_lote
  ADD COLUMN IF NOT EXISTS estoque_destino_movimentado BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS conferido_por TEXT,
  ADD COLUMN IF NOT EXISTS observacao_recebimento TEXT;

ALTER TABLE public.transferencias_lote_itens
  ADD COLUMN IF NOT EXISTS quantidade_recebida NUMERIC,
  ADD COLUMN IF NOT EXISTS observacao_recebimento TEXT;

-- Atualiza constraint de status para aceitar RECEBIDO_COM_DIVERGENCIA
ALTER TABLE public.transferencias_lote
  DROP CONSTRAINT IF EXISTS transferencias_lote_status_check;

ALTER TABLE public.transferencias_lote
  ADD CONSTRAINT transferencias_lote_status_check
  CHECK (status IN ('RASCUNHO', 'EM_TRANSITO', 'RECEBIDO', 'RECEBIDO_COM_DIVERGENCIA', 'CANCELADO'));

NOTIFY pgrst, 'reload schema';
