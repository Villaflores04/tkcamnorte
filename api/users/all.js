import { requireAdmin } from '../_lib/auth.js';
import { supabase } from '../_lib/supabase.js';
import masterlistHandler from '../_lib/masterlist-handler.js';

export default async function handler(req, res) {
  if (req.query?.resource === 'masterlist') return masterlistHandler(req, res);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (!await requireAdmin(req, res)) return;

  const { data, error } = await supabase
    .from('users')
    .select('id, full_name, username, role, profile_image_url, created_at')
    .order('created_at', { ascending: true });

  if (error) return res.status(500).json({ error: error.message });
  res.status(200).json(data);
}
