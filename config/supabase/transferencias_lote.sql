-- =============================================================================
-- JPS ALMOXARIFADO - MÓDULO DE TRANSFERÊNCIAS & ROMANEIOS EM LOTE (SUPABASE)
-- Controla envios e transferências de grandes quantidades de itens entre obras,
-- para o Almoxarifado Central ou destinos externos, com baixa automática no
-- estoque e geração de Romaneio Oficial em PDF A4 e Excel.
-- Script 100% idempotente: execute com segurança no SQL Editor do Supabase.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.transferencias_lote (
  id BIGSERIAL PRIMARY KEY,
  numero TEXT UNIQUE NOT NULL,
  data_envio DATE NOT NULL DEFAULT CURRENT_DATE,
  tipo_destino TEXT NOT NULL DEFAULT 'INTERNO' CHECK (tipo_destino IN ('INTERNO', 'EXTERNO')),
  obra_origem_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
  almoxarifado_origem_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL,
  origem_nome TEXT,
  obra_destino_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
  almoxarifado_destino_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL,
  destino_nome TEXT NOT NULL,
  responsavel_envio TEXT NOT NULL,
  responsavel_recebimento TEXT,
  motorista TEXT,
  veiculo_placa TEXT,
  nota_fiscal TEXT,
  status TEXT NOT NULL DEFAULT 'EM_TRANSITO' CHECK (status IN ('RASCUNHO', 'EM_TRANSITO', 'RECEBIDO', 'RECEBIDO_COM_DIVERGENCIA', 'CANCELADO')),
  estoque_movimentado BOOLEAN NOT NULL DEFAULT FALSE,
  estoque_destino_movimentado BOOLEAN NOT NULL DEFAULT FALSE,
  conferido_por TEXT,
  observacao_recebimento TEXT,
  data_recebimento TIMESTAMPTZ,
  observacoes TEXT,
  criado_em TIMESTAMPTZ DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.transferencias_lote_itens (
  id BIGSERIAL PRIMARY KEY,
  transferencia_id BIGINT NOT NULL REFERENCES public.transferencias_lote(id) ON DELETE CASCADE,
  produto_id BIGINT REFERENCES public.produtos(id) ON DELETE SET NULL,
  codigo_item TEXT,
  descricao TEXT NOT NULL,
  unidade TEXT DEFAULT 'UN',
  tag_patrimonio TEXT,
  condicao TEXT DEFAULT 'BOM',
  quantidade NUMERIC NOT NULL DEFAULT 1,
  saldo_origem_antes NUMERIC DEFAULT 0,
  quantidade_recebida NUMERIC,
  observacao_recebimento TEXT,
  observacao TEXT,
  ordem INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS transferencias_lote_origem_idx ON public.transferencias_lote (obra_origem_id, almoxarifado_origem_id);
CREATE INDEX IF NOT EXISTS transferencias_lote_destino_idx ON public.transferencias_lote (obra_destino_id, almoxarifado_destino_id);
CREATE INDEX IF NOT EXISTS transferencias_lote_status_idx ON public.transferencias_lote (status, data_envio DESC);
CREATE INDEX IF NOT EXISTS transferencias_lote_itens_trf_idx ON public.transferencias_lote_itens (transferencia_id, ordem);

-- Permissões PostgREST / Supabase API (padrão do projeto)
ALTER TABLE public.transferencias_lote DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.transferencias_lote_itens DISABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.transferencias_lote TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.transferencias_lote_itens TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
