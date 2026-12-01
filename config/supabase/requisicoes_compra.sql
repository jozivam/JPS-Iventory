-- =============================================================================
-- JPS ALMOXARIFADO - MÓDULO DE REQUISIÇÕES DE COMPRA (SUPABASE)
-- Armazena solicitações de compra / reposição de materiais com múltiplos itens,
-- centro de custo, prioridade, status de aprovação/recebimento e geração de PDF.
-- Script 100% idempotente: execute com segurança no SQL Editor do Supabase.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.requisicoes_compra (
  id BIGSERIAL PRIMARY KEY,
  numero TEXT UNIQUE NOT NULL,
  data_solicitacao DATE NOT NULL DEFAULT CURRENT_DATE,
  solicitante TEXT NOT NULL,
  solicitante_id BIGINT,
  setor TEXT DEFAULT 'Campo / Obra',
  centro_custo TEXT,
  prioridade TEXT NOT NULL DEFAULT 'NORMAL' CHECK (prioridade IN ('BAIXA', 'NORMAL', 'ALTA', 'URGENTE')),
  status TEXT NOT NULL DEFAULT 'ENVIADA' CHECK (status IN ('RASCUNHO', 'ENVIADA', 'APROVADA', 'COMPRADA', 'RECEBIDA_PARCIAL', 'RECEBIDA', 'CANCELADA')),
  numero_pedido_erp TEXT,
  fornecedor TEXT,
  email_destino TEXT,
  observacoes TEXT,
  obra_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
  almoxarifado_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.requisicoes_compra_itens (
  id BIGSERIAL PRIMARY KEY,
  requisicao_compra_id BIGINT NOT NULL REFERENCES public.requisicoes_compra(id) ON DELETE CASCADE,
  produto_id BIGINT REFERENCES public.produtos(id) ON DELETE SET NULL,
  codigo_item TEXT,
  descricao TEXT NOT NULL,
  unidade TEXT DEFAULT 'UN',
  quantidade_solicitada NUMERIC NOT NULL DEFAULT 1,
  quantidade_estoque NUMERIC NOT NULL DEFAULT 0,
  quantidade_recebida NUMERIC NOT NULL DEFAULT 0,
  justificativa TEXT,
  ordem INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS requisicoes_compra_obra_idx ON public.requisicoes_compra (obra_id, almoxarifado_id);
CREATE INDEX IF NOT EXISTS requisicoes_compra_status_idx ON public.requisicoes_compra (status, data_solicitacao DESC);
CREATE INDEX IF NOT EXISTS requisicoes_compra_itens_req_idx ON public.requisicoes_compra_itens (requisicao_compra_id, ordem);

-- Permissões PostgREST / Supabase API (compatível com o padrão do projeto)
ALTER TABLE public.requisicoes_compra DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.requisicoes_compra_itens DISABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.requisicoes_compra TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.requisicoes_compra_itens TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
