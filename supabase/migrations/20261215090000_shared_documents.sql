create table public.shared_documents (
 id uuid primary key default gen_random_uuid(),
 title text not null check (length(trim(title)) between 1 and 120),
 category text not null check (length(trim(category)) between 1 and 60),
 filename text not null,
 content_base64 text not null check (length(content_base64) between 1 and 4194304),
 revision uuid not null default gen_random_uuid(),
 updated_at timestamptz not null default now(),
 updated_by uuid not null,
 archived boolean not null default false
);
alter table public.shared_documents enable row level security;
revoke all on public.shared_documents from public, anon, authenticated;
grant select, insert, update on public.shared_documents to service_role;
create unique index shared_document_title on public.shared_documents(lower(category), lower(title)) where not archived;
