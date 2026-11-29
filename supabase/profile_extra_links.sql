-- Trīs jaunas saites sportista profilā: LVS, Sportlat, Skriesim.lv.
-- Palaist vienreiz Supabase SQL editorā. Drošs palaist atkārtoti.
alter table profiles add column if not exists lvs_url text;
alter table profiles add column if not exists sportlat_url text;
alter table profiles add column if not exists skriesim_url text;

-- Saites no trenera tabulas tikai tiem, kas ir portālā. Jau ielikto neaiztiek.
update profiles p set
  lvs_url      = coalesce(nullif(p.lvs_url, ''), v.lvs),
  sportlat_url = coalesce(nullif(p.sportlat_url, ''), v.sportlat),
  skriesim_url = coalesce(nullif(p.skriesim_url, ''), v.skriesim)
from (values
  ('Aiga Taulīna', 'https://athletics.lv/en/person/35255', 'https://www.sportlat.lv/dalibnieki/74607/aiga-taulina', 'http://skriesim.lv/athletes?id=65546'),
  ('Aivars Brezinskis', 'https://athletics.lv/lv/person/8742', 'https://www.sportlat.lv/dalibnieki/145387/aivars-brezinskis', 'http://skriesim.lv/athletes?id=9442'),
  ('Andis Eglītis', 'https://athletics.lv/lv/person/50799', null, 'http://skriesim.lv/athletes?id=66020'),
  ('Andris Markavs', 'https://athletics.lv/lv/person/46574', 'https://www.sportlat.lv/dalibnieki/116666/andris-markavs', null),
  ('Artjoms Seņins', 'https://athletics.lv/en/person/38814', 'https://www.sportlat.lv/dalibnieki/128466/artjoms-senins', 'http://skriesim.lv/athletes?id=62219'),
  ('Gita Muceniece', 'https://athletics.lv/lv/person/39783', 'https://www.sportlat.lv/dalibnieki/64419/gita-muceniece', 'http://skriesim.lv/athletes?id=63219'),
  ('Komass Toms', 'https://athletics.lv/en/person/25161', 'https://www.sportlat.lv/dalibnieki/145765/toms-komass', 'http://www.skriesim.lv/athletes?id=45661'),
  ('Krišs Pinkulis', 'https://athletics.lv/lv/person/71256', 'https://www.sportlat.lv/dalibnieki/147959/kriss-pinkulis', 'http://skriesim.lv/athletes?id=67000'),
  ('Krista Bome', 'https://athletics.lv/lv/person/46524', 'https://www.sportlat.lv/dalibnieki/77430/krista-bome', 'http://skriesim.lv/athletes?id=60705'),
  ('Marija Samsonova', null, 'https://www.sportlat.lv/dalibnieki/149148/marija-samsonova', null),
  ('Mārtiņš Viļums', 'https://athletics.lv/en/person/26430', 'https://www.sportlat.lv/dalibnieki/58081/martins-vilums', 'http://skriesim.lv/athletes?id=48789'),
  ('Ņikita Samsonovs', 'https://athletics.lv/en/person/39879', 'https://www.sportlat.lv/dalibnieki/133877/nikita-samsonovs', 'http://skriesim.lv/athletes?id=62839'),
  ('Nils Ozols', 'https://athletics.lv/lv/person/46300', 'https://www.sportlat.lv/dalibnieki/50959/nils-ozols', null),
  ('Sandis Linards Dūda', 'https://athletics.lv/lv/person/55909', 'https://www.sportlat.lv/dalibnieki/66807/sandis-linards-duda', 'http://skriesim.lv/athletes?id=67939'),
  ('Vladimirs Logins', 'https://athletics.lv/lv/person/3223', 'https://www.sportlat.lv/dalibnieki/141763/vladimirs-logins-vilkaste', 'http://skriesim.lv/athletes?id=3547')
) as v(full_name, lvs, sportlat, skriesim)
where p.full_name = v.full_name and p.role = 'athlete';
