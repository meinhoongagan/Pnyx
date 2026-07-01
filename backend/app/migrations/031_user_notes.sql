-- Add user_notes column to meetings table to store verbatim notes taken during recording
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS user_notes TEXT;
