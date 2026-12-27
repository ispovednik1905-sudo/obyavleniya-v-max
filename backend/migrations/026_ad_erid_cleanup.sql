-- 026_ad_erid_cleanup: do not reuse an erid from the sample creative; rebuild legal blocks from structured advertiser data.

UPDATE ad_templates SET erid = '' WHERE erid = '2Vtzqvdwkqn';
UPDATE ad_schedules SET erid = '' WHERE erid = '2Vtzqvdwkqn';

UPDATE ad_templates t
SET legal_text = CASE
      WHEN a.id IS NULL OR btrim(a.name) = '' THEN ''
      ELSE 'Реклама. ' || a.name ||
        CASE WHEN btrim(a.inn) <> '' THEN ', ИНН ' || a.inn ELSE '' END ||
        CASE WHEN btrim(t.erid) <> '' THEN ', erid: ' || t.erid ELSE '' END
    END,
    updated_at = NOW()
FROM advertisers a
WHERE a.id = t.advertiser_id;

UPDATE ad_schedules s
SET legal_text = CASE
      WHEN a.id IS NULL OR btrim(a.name) = '' THEN ''
      ELSE 'Реклама. ' || a.name ||
        CASE WHEN btrim(a.inn) <> '' THEN ', ИНН ' || a.inn ELSE '' END ||
        CASE WHEN btrim(s.erid) <> '' THEN ', erid: ' || s.erid ELSE '' END
    END,
    updated_at = NOW()
FROM advertisers a
WHERE a.id = s.advertiser_id;
