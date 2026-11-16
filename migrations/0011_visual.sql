-- A drawing described by data, such as an array, a tree or a small table (see src/schematic.ts).
-- When a question has one, the API builds the SVG from it and sends that as the question's figure.
ALTER TABLE questions ADD COLUMN visual TEXT;
ALTER TABLE catalog_questions ADD COLUMN visual TEXT;
ALTER TABLE recall_questions ADD COLUMN visual TEXT;
