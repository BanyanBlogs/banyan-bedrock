UPDATE branches SET description = 'Questions for everyone. Real answers from real people.' WHERE slug = 'askbanyan' AND description = 'Questions for the whole tree. Real answers from real people.';
--> statement-breakpoint
UPDATE branches SET description = 'Banyan itself — feedback, bugs, and ideas.' WHERE slug = 'meta' AND description = 'Banyan itself — feedback, bugs, ideas, how this place should grow.';
--> statement-breakpoint
UPDATE branches SET rules = 'Say what''s broken and what you''d change.' WHERE slug = 'meta' AND rules = 'Say what''s broken and what you''d change. The mod log is public here like everywhere.';
