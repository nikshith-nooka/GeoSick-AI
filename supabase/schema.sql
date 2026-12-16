-- Accounts for GeoSick. Run once in the Supabase SQL editor of a new project.
-- Only profiles are stored here: health history, issues and water logs stay in the browser.

create table public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    full_name text not null default '',
    email text,
    phone text,
    dob text,
    place text,
    gender text,
    is_admin boolean not null default false,
    created_at timestamptz not null default now()
);

-- Create the profile from the sign-up form. is_admin is never read from user input.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    insert into public.profiles (id, full_name, email, phone, dob, place, gender)
    values (
        new.id,
        coalesce(new.raw_user_meta_data ->> 'full_name', ''),
        new.email,
        new.raw_user_meta_data ->> 'phone',
        new.raw_user_meta_data ->> 'dob',
        new.raw_user_meta_data ->> 'place',
        new.raw_user_meta_data ->> 'gender'
    );
    return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
    for each row execute function public.handle_new_user();

-- security definer, so the policy below does not call itself
create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

create function public.delete_own_account() returns void
language sql security definer set search_path = '' as $$
    delete from auth.users where id = auth.uid();
$$;

revoke execute on function public.handle_new_user(), public.is_admin(), public.delete_own_account() from public, anon;
grant execute on function public.is_admin(), public.delete_own_account() to authenticated;

alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, place, gender) on public.profiles to authenticated; -- not is_admin

create policy "read own profile, admins read all" on public.profiles
    for select to authenticated using (id = (select auth.uid()) or (select public.is_admin()));
create policy "update own profile" on public.profiles
    for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- To make someone an admin, run this in the SQL editor:
--   update public.profiles set is_admin = true where email = 'you@example.com';
