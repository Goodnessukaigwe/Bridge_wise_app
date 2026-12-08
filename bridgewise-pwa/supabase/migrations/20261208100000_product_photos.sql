-- Product photos for the shop link. Safe to run again.
-- A public bucket: anyone with a photo's address can view it. Only the server
-- (service role key) can add or remove files, so no storage policies are added.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-photos', 'product-photos', true, 600000, array['image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
