import { validateAnnouncement } from '../_lib/announcement-validation.js';
import { requireUser, requireAdmin, CATEGORIES } from '../_lib/auth.js';
import { supabase, ANNOUNCEMENT_SELECT } from '../_lib/supabase.js';
import { attachReactions } from '../_lib/reactions.js';
import { databaseErrorMessage } from '../_lib/db-errors.js';
import { removeVoiceFile } from '../_lib/voice.js';

async function removeStorageFiles(announcementId) {
  const { data: files } = await supabase
    .from('announcement_attachments')
    .select('file_url')
    .eq('announcement_id', announcementId);
  const paths = (files || [])
    .map((f) => {
      try {
        const url = new URL(f.file_url);
        const parts = url.pathname.split('/announcement-attachments/');
        return parts[1] ? decodeURIComponent(parts[1]) : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (paths.length) {
    await supabase.storage.from('announcement-attachments').remove(paths);
  }
}

export default async function handler(req, res) {
  const session = await requireUser(req, res);
  if (!session) return;
  const { id } = req.query || {};
  if (!id) return res.status(400).json({ error: 'Missing announcement id' });

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('announcements')
      .select(ANNOUNCEMENT_SELECT)
      .eq('id', id)
      .single();
    if (error) return res.status(404).json({ error: 'Hindi nahanap ang anunsyo.' });
    const [withRx] = await attachReactions([data], session.userId);
    return res.status(200).json(withRx);
  }

  if (req.method === 'PUT') {
    if (!await requireAdmin(req, res)) return;
    const validationError = validateAnnouncement(req.body || {});
    if (req.method !== 'DELETE' && validationError) return res.status(400).json({ error: validationError });
    const { title, content, category, deadlineDate, startsAt, endsAt, isPinned, attachments, coverImageUrl } = req.body || {};
    const updates = { updated_by: session.userId, updated_at: new Date().toISOString() };
    if (title) updates.title = String(title).trim();
    if (content) updates.content = String(content).trim();
    if (category) {
      if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Invalid category' });
      updates.category = category;
    }
    if (deadlineDate !== undefined) updates.deadline_date = deadlineDate || null;
    if (startsAt !== undefined) updates.starts_at = startsAt || null;
    if (endsAt !== undefined) updates.ends_at = endsAt || null;
    if (isPinned !== undefined) updates.is_pinned = Boolean(isPinned);
    if (coverImageUrl !== undefined) updates.cover_image_url = coverImageUrl || null;

    if (req.body.venue !== undefined) updates.venue = String(req.body.venue || '').trim() || null;
    if (req.body.callTime !== undefined) updates.call_time = req.body.callTime || null;
    if (req.body.requiresAck !== undefined) updates.requires_ack = Boolean(req.body.requiresAck);
    if (req.body.boardKind !== undefined) updates.board_kind = req.body.boardKind || null;
    if (req.body.priority !== undefined) updates.priority = req.body.priority;
    if (req.body.amountDue !== undefined) updates.amount_due = req.body.amountDue === '' || req.body.amountDue === null ? null : Number(req.body.amountDue);
    if (req.body.requiresSubmission !== undefined) updates.requires_submission = Boolean(req.body.requiresSubmission);
    if (req.body.boardStatus !== undefined) updates.board_status = req.body.boardStatus;

    let oldVoiceUrl = null;
    if (req.body.voiceUrl !== undefined) {
      updates.voice_url = req.body.voiceUrl || null;
      updates.voice_duration = req.body.voiceUrl && Number.isInteger(req.body.voiceDuration) ? req.body.voiceDuration : null;
      const { data: before } = await supabase.from('announcements').select('voice_url').eq('id', id).maybeSingle();
      oldVoiceUrl = before?.voice_url || null;
    }

    const { error: updateError } = await supabase.from('announcements').update(updates).eq('id', id);
    if (updateError) return res.status(500).json({ error: databaseErrorMessage(updateError, 'Unable to save this announcement. Please try again.') });

    if (oldVoiceUrl && oldVoiceUrl !== updates.voice_url) await removeVoiceFile(oldVoiceUrl);

    if (Array.isArray(attachments)) {
      await removeStorageFiles(id);
      await supabase.from('announcement_attachments').delete().eq('announcement_id', id);
      if (attachments.length) {
        await supabase.from('announcement_attachments').insert(
          attachments.map((a) => ({
            announcement_id: id,
            file_url: a.fileUrl,
            file_name: a.fileName,
            file_size: a.fileSize || null
          }))
        );
      }
    }

    const { data } = await supabase.from('announcements').select(ANNOUNCEMENT_SELECT).eq('id', id).single();
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    if (!await requireAdmin(req, res)) return;
    const { data: doomed } = await supabase.from('announcements').select('voice_url').eq('id', id).maybeSingle();
    await supabase.from('comments').delete().eq('announcement_id', id);
    await supabase.from('announcement_reactions').delete().eq('announcement_id', id);
    await removeStorageFiles(id);
    await supabase.from('announcement_attachments').delete().eq('announcement_id', id);
    const { error } = await supabase.from('announcements').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    await removeVoiceFile(doomed?.voice_url);
    return res.status(200).json({ success: true });
  }

  res.status(405).json({ error: 'Method not allowed' });
}
