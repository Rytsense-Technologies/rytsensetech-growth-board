-- Safe approvals: bind every approval to one exact operation and consume it once;
-- bind draft approval to the exact revision a human approved; claim drafts atomically.

alter table public.agent_approvals add column if not exists op_key text;
alter table public.agent_approvals add column if not exists used_at timestamptz;

alter table public.agent_approvals drop constraint if exists agent_approvals_status_check;
alter table public.agent_approvals
  add constraint agent_approvals_status_check
  check (status in ('pending', 'approved', 'rejected', 'consumed'));

-- Legacy approvals had no operation binding: retire them so none can be replayed.
update public.agent_approvals
  set status = 'rejected', decided_at = coalesce(decided_at, now())
  where op_key is null and status in ('pending', 'approved');

create index if not exists agent_approvals_op_idx
  on public.agent_approvals (organization_id, kind, op_key, status);

-- At most one open approval per exact operation.
create unique index if not exists agent_approvals_one_open_per_op
  on public.agent_approvals (organization_id, kind, op_key)
  where status in ('pending', 'approved') and op_key is not null;

alter table public.content_drafts add column if not exists approved_revision text;

alter table public.content_drafts drop constraint if exists content_drafts_status_check;
alter table public.content_drafts
  add constraint content_drafts_status_check
  check (status in ('draft', 'approved', 'rejected', 'publishing', 'published', 'failed'));

-- Approved drafts from before revision binding must be re-approved.
update public.content_drafts set status = 'draft'
  where status = 'approved' and approved_revision is null;
