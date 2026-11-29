-- =============================================================================
-- JPS ALMOXARIFADO - ARQUITETURA MULTI-OBRAS E MULTI-ALMOXARIFADOS (SUPABASE)
-- Cria tabelas 'obras' e 'almoxarifados', vincula produtos, movimentações,
-- requisições e colaboradores, e migra todo o histórico atual sem perda de dados.
-- Script 100% idempotente: pode ser executado com segurança no SQL Editor.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.obras (
  id BIGSERIAL PRIMARY KEY,
  codigo TEXT UNIQUE NOT NULL,
  nome TEXT NOT NULL,
  cidade_uf TEXT,
  responsavel TEXT,
  status TEXT NOT NULL DEFAULT 'ATIVA' CHECK (status IN ('ATIVA', 'INATIVA', 'ENCERRADA')),
  observacoes TEXT,
  criado_em TIMESTAMPTZ DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.almoxarifados (
  id BIGSERIAL PRIMARY KEY,
  obra_id BIGINT NOT NULL REFERENCES public.obras(id) ON DELETE CASCADE,
  codigo TEXT NOT NULL,
  nome TEXT NOT NULL,
  responsavel TEXT,
  localizacao TEXT,
  status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'INATIVO')),
  criado_em TIMESTAMPTZ DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (obra_id, codigo)
);

-- 1. Cria Obra Principal e Almoxarifado Central caso ainda não existam
INSERT INTO public.obras (codigo, nome, cidade_uf, responsavel, status, observacoes)
SELECT 'OBR-001', 'Obra Principal', 'Nobres - MT', 'Jozivam Silva', 'ATIVA', 'Obra inicial migrada automaticamente'
WHERE NOT EXISTS (SELECT 1 FROM public.obras);

INSERT INTO public.almoxarifados (obra_id, codigo, nome, responsavel, localizacao, status)
SELECT o.id, 'ALM-001', 'Almoxarifado Central', 'Jozivam Silva', 'Canteiro Principal', 'ATIVO'
FROM public.obras o
WHERE o.id = (SELECT MIN(id) FROM public.obras)
  AND NOT EXISTS (SELECT 1 FROM public.almoxarifados WHERE obra_id = o.id);

-- 2. Adiciona colunas obra_id e almoxarifado_id nas tabelas operacionais
ALTER TABLE public.produtos
  ADD COLUMN IF NOT EXISTS obra_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS almoxarifado_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL;

ALTER TABLE public.movimentacoes
  ADD COLUMN IF NOT EXISTS obra_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS almoxarifado_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL;

ALTER TABLE public.colaboradores
  ADD COLUMN IF NOT EXISTS obra_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS almoxarifado_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'requisicoes'
  ) THEN
    ALTER TABLE public.requisicoes
      ADD COLUMN IF NOT EXISTS obra_id BIGINT REFERENCES public.obras(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS almoxarifado_id BIGINT REFERENCES public.almoxarifados(id) ON DELETE SET NULL;
  END IF;
END $$;

-- 3. Troca constraint UNIQUE(sku) para UNIQUE(sku, almoxarifado_id) para o mesmo SKU existir em várias obras
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.produtos'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (sku)'
  LOOP
    EXECUTE format('ALTER TABLE public.produtos DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS produtos_sku_almoxarifado_uidx
  ON public.produtos (sku, almoxarifado_id)
  WHERE sku IS NOT NULL AND almoxarifado_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS produtos_obra_almox_idx ON public.produtos (obra_id, almoxarifado_id);
CREATE INDEX IF NOT EXISTS movimentacoes_obra_almox_idx ON public.movimentacoes (obra_id, almoxarifado_id);
CREATE INDEX IF NOT EXISTS movimentacoes_colaborador_idx ON public.movimentacoes (colaborador_id);

-- 4. Migra todos os registros existentes sem obra/almoxarifado para a Obra 1 / Almoxarifado 1
DO $$
DECLARE
  v_obra_id BIGINT;
  v_almox_id BIGINT;
BEGIN
  SELECT MIN(id) INTO v_obra_id FROM public.obras;
  SELECT MIN(id) INTO v_almox_id FROM public.almoxarifados WHERE obra_id = v_obra_id;

  UPDATE public.produtos
  SET obra_id = COALESCE(obra_id, v_obra_id),
      almoxarifado_id = COALESCE(almoxarifado_id, v_almox_id)
  WHERE obra_id IS NULL OR almoxarifado_id IS NULL;

  UPDATE public.movimentacoes m
  SET obra_id = COALESCE(m.obra_id, p.obra_id, v_obra_id),
      almoxarifado_id = COALESCE(m.almoxarifado_id, p.almoxarifado_id, v_almox_id)
  FROM public.produtos p
  WHERE p.id = m.produto_id
    AND (m.obra_id IS NULL OR m.almoxarifado_id IS NULL);

  UPDATE public.movimentacoes
  SET obra_id = COALESCE(obra_id, v_obra_id),
      almoxarifado_id = COALESCE(almoxarifado_id, v_almox_id)
  WHERE obra_id IS NULL OR almoxarifado_id IS NULL;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'requisicoes'
  ) THEN
    EXECUTE format(
      'UPDATE public.requisicoes r SET obra_id = COALESCE(r.obra_id, p.obra_id, %s), almoxarifado_id = COALESCE(r.almoxarifado_id, p.almoxarifado_id, %s) FROM public.produtos p WHERE p.id = r.produto_id AND (r.obra_id IS NULL OR r.almoxarifado_id IS NULL)',
      v_obra_id, v_almox_id
    );
  END IF;
END $$;

-- 5. Libera acesso REST (PostgREST / Anon Key) e recarrega o cache de schema do Supabase
ALTER TABLE public.obras DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.almoxarifados DISABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.obras TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.almoxarifados TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

