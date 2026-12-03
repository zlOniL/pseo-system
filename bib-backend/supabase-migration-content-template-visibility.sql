-- Templates regulares alimentam a biblioteca de secções; não são páginas para revisão/publicação.
ALTER TABLE contents
  ADD COLUMN IF NOT EXISTS is_template boolean NOT NULL DEFAULT false;

-- Marca templates já gerados comparando o conteúdo persistido com a versão do template.
UPDATE contents AS content
SET is_template = true
FROM service_templates AS template
WHERE NOT template.is_main_page
  AND content.service_id = template.service_id
  AND (
    (content.html IS NOT NULL AND template.html IS NOT NULL AND content.html = template.html)
    OR (
      content.content_json IS NOT NULL
      AND template.content_json IS NOT NULL
      AND content.content_json = template.content_json
    )
  );
