"""Migrate legacy umbrella food lots, links, shopping entries, habits, and events to split foods."""

import json
import logging
import unicodedata
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4, uuid5

from alembic import op
from sqlalchemy import text

revision: str = "9f2a4c7e1b80"
down_revision: str | Sequence[str] | None = "7c1d8e4a2b31"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SPEIS_NAMESPACE = UUID("6f1c7a52-3d0e-4b8e-9a51-0c8f2e7d4b19")
LEVEL_ORDER = {"low": 0, "half": 1, "full": 2}
STRIP_PUNCTUATION = frozenset("-.'/,;:()")
STRIP_LEADING = " \t-:,;/|."
MAX_VARIANT_LENGTH = 40

# Frozen migration inputs. The catalog sync following Alembic populates full public
# catalog metadata (aliases, shelf lives, OFF tags, reference prices).
# key -> (name_de, name_en, short_de, short_en, category, location_kind, date_kind)
TARGET_FOODS: dict[str, tuple[str, str, str, str, str, str, str]] = {
    "black_pepper": ("Pfeffer", "Black pepper", "Pf", "Bl", "spices", "pantry", "best_before"),
    "paprika_powder": (
        "Paprikapulver",
        "Paprika powder",
        "Pa",
        "Pa",
        "spices",
        "pantry",
        "best_before",
    ),
    "cinnamon": ("Zimt", "Cinnamon", "Zi", "Ci", "spices", "pantry", "best_before"),
    "curry_powder": ("Curry", "Curry powder", "Cu", "Cu", "spices", "pantry", "best_before"),
    "oregano": ("Oregano", "Oregano", "Or", "Or", "spices", "pantry", "best_before"),
    "cumin": ("Kreuzkümmel", "Cumin", "Kr", "Cu", "spices", "pantry", "best_before"),
    "turmeric": ("Kurkuma", "Turmeric", "Ku", "Tu", "spices", "pantry", "best_before"),
    "nutmeg": ("Muskat", "Nutmeg", "Mu", "Nu", "spices", "pantry", "best_before"),
    "cardamom": ("Kardamom", "Cardamom", "Ka", "Ca", "spices", "pantry", "best_before"),
    "cloves": ("Nelken", "Cloves", "Ne", "Cl", "spices", "pantry", "best_before"),
    "saffron": ("Safran", "Saffron", "Sa", "Sa", "spices", "pantry", "best_before"),
    "marjoram": ("Majoran", "Marjoram", "Ma", "Ma", "spices", "pantry", "best_before"),
    "thyme": ("Thymian", "Thyme", "Th", "Th", "spices", "pantry", "best_before"),
    "rosemary": ("Rosmarin", "Rosemary", "Ro", "Ro", "spices", "pantry", "best_before"),
    "bay_leaves": ("Lorbeer", "Bay leaves", "Lo", "Ba", "spices", "pantry", "best_before"),
    "caraway": ("Kümmel", "Caraway", "Kü", "Ca", "spices", "pantry", "best_before"),
    "coriander_spice": (
        "Koriander (Gewürz)",
        "Coriander spice",
        "Ko",
        "Co",
        "spices",
        "pantry",
        "best_before",
    ),
    "chili_powder": (
        "Chilipulver",
        "Chili powder",
        "Ch",
        "Ch",
        "spices",
        "pantry",
        "best_before",
    ),
    "cayenne_pepper": (
        "Cayennepfeffer",
        "Cayenne pepper",
        "Ca",
        "Ca",
        "spices",
        "pantry",
        "best_before",
    ),
    "garlic_powder": (
        "Knoblauchpulver",
        "Garlic powder",
        "Kn",
        "Ga",
        "spices",
        "pantry",
        "best_before",
    ),
    "onion_powder": (
        "Zwiebelpulver",
        "Onion powder",
        "Zw",
        "On",
        "spices",
        "pantry",
        "best_before",
    ),
    "herb_salt": ("Kräutersalz", "Herb salt", "Kr", "He", "spices", "pantry", "best_before"),
    "salt": ("Salz", "Salt", "Sa", "Sa", "spices", "pantry", "best_before"),
    "vanilla_pod": ("Vanilleschote", "Vanilla pod", "Va", "Va", "spices", "pantry", "best_before"),
    "garam_masala": (
        "Garam Masala",
        "Garam masala",
        "Ga",
        "Ga",
        "spices",
        "pantry",
        "best_before",
    ),
    "ras_el_hanout": (
        "Ras el Hanout",
        "Ras el hanout",
        "Ra",
        "Ra",
        "spices",
        "pantry",
        "best_before",
    ),
    "herbes_de_provence": (
        "Kräuter der Provence",
        "Herbes de Provence",
        "Kr",
        "He",
        "spices",
        "pantry",
        "best_before",
    ),
    "allspice": ("Piment", "Allspice", "Pi", "Al", "spices", "pantry", "best_before"),
    "star_anise": ("Sternanis", "Star anise", "St", "St", "spices", "pantry", "best_before"),
    "sage": ("Salbei", "Sage", "Sa", "Sa", "spices", "pantry", "best_before"),
    "savory": ("Bohnenkraut", "Savory", "Bo", "Sa", "spices", "pantry", "best_before"),
    "tarragon": ("Estragon", "Tarragon", "Es", "Ta", "spices", "pantry", "best_before"),
    "juniper_berries": (
        "Wacholderbeeren",
        "Juniper berries",
        "Wa",
        "Ju",
        "spices",
        "pantry",
        "best_before",
    ),
    "coca_cola": ("Coca-Cola", "Coca-Cola", "Co", "Co", "drinks", "pantry", "best_before"),
    "pepsi": ("Pepsi", "Pepsi", "Pe", "Pe", "drinks", "pantry", "best_before"),
    "fanta": ("Fanta", "Fanta", "Fa", "Fa", "drinks", "pantry", "best_before"),
    "sprite": ("Sprite", "Sprite", "Sp", "Sp", "drinks", "pantry", "best_before"),
    "mezzo_mix": ("Mezzo Mix", "Mezzo Mix", "Me", "Me", "drinks", "pantry", "best_before"),
    "paulaner_spezi": (
        "Paulaner Spezi",
        "Paulaner Spezi",
        "Pa",
        "Pa",
        "drinks",
        "pantry",
        "best_before",
    ),
    "fritz_kola": ("Fritz-Kola", "Fritz-Kola", "Fr", "Fr", "drinks", "pantry", "best_before"),
    "afri_cola": ("Afri Cola", "Afri Cola", "Af", "Af", "drinks", "pantry", "best_before"),
    "dr_pepper": ("Dr Pepper", "Dr Pepper", "Dr", "Dr", "drinks", "pantry", "best_before"),
    "red_bull": ("Red Bull", "Red Bull", "Re", "Re", "drinks", "pantry", "best_before"),
    "monster_energy": (
        "Monster Energy",
        "Monster Energy",
        "Mo",
        "Mo",
        "drinks",
        "pantry",
        "best_before",
    ),
    "fuze_tea": ("Fuze Tea", "Fuze Tea", "Fu", "Fu", "drinks", "pantry", "best_before"),
    "lipton_ice_tea": (
        "Lipton Ice Tea",
        "Lipton Ice Tea",
        "Li",
        "Li",
        "drinks",
        "pantry",
        "best_before",
    ),
    "schweppes": ("Schweppes", "Schweppes", "Sc", "Sc", "drinks", "pantry", "best_before"),
    "bionade": ("Bionade", "Bionade", "Bi", "Bi", "drinks", "pantry", "best_before"),
    "club_mate": ("Club-Mate", "Club-Mate", "Cl", "Cl", "drinks", "pantry", "best_before"),
    "spezi": ("Spezi", "Cola mix", "Sp", "Co", "drinks", "pantry", "best_before"),
    "cola": ("Cola", "Cola", "Co", "Co", "drinks", "pantry", "best_before"),
    "iced_tea": ("Eistee", "Iced tea", "Ei", "Ic", "drinks", "pantry", "best_before"),
    "energy_drink": ("Energy Drink", "Energy drink", "En", "En", "drinks", "pantry", "best_before"),
    "tonic_water": ("Tonic Water", "Tonic water", "To", "To", "drinks", "pantry", "best_before"),
    "mate": ("Mate", "Mate drink", "Ma", "Ma", "drinks", "pantry", "best_before"),
    "orange_soda": (
        "Orangenlimonade",
        "Orange soda",
        "Or",
        "Or",
        "drinks",
        "pantry",
        "best_before",
    ),
    "lemon_soda": ("Zitronenlimonade", "Lemonade", "Zi", "Le", "drinks", "pantry", "best_before"),
    "black_tea": ("Schwarztee", "Black tea", "Sc", "Bl", "coffee_tea", "pantry", "best_before"),
    "green_tea": ("Grüntee", "Green tea", "Gr", "Gr", "coffee_tea", "pantry", "best_before"),
    "herbal_tea": ("Kräutertee", "Herbal tea", "Kr", "He", "coffee_tea", "pantry", "best_before"),
    "peppermint_tea": (
        "Pfefferminztee",
        "Peppermint tea",
        "Pf",
        "Pe",
        "coffee_tea",
        "pantry",
        "best_before",
    ),
    "chamomile_tea": (
        "Kamillentee",
        "Chamomile tea",
        "Ka",
        "Ch",
        "coffee_tea",
        "pantry",
        "best_before",
    ),
    "fruit_tea": ("Früchtetee", "Fruit tea", "Fr", "Fr", "coffee_tea", "pantry", "best_before"),
    "rooibos_tea": (
        "Rooibostee",
        "Rooibos tea",
        "Ro",
        "Ro",
        "coffee_tea",
        "pantry",
        "best_before",
    ),
    "chai_tea": ("Chai Tee", "Chai tea", "Ch", "Ch", "coffee_tea", "pantry", "best_before"),
    "basil": ("Basilikum", "Basil", "Ba", "Ba", "fresh_herbs", "fridge", "best_before"),
    "parsley": ("Petersilie", "Parsley", "Pe", "Pa", "fresh_herbs", "fridge", "best_before"),
    "chives": ("Schnittlauch", "Chives", "Sc", "Ch", "fresh_herbs", "fridge", "best_before"),
    "fresh_coriander": (
        "Frischer Koriander",
        "Fresh coriander",
        "Fr",
        "Fr",
        "fresh_herbs",
        "fridge",
        "best_before",
    ),
    "dill": ("Dill", "Dill", "Di", "Di", "fresh_herbs", "fridge", "best_before"),
    "mint": ("Minze", "Mint", "Mi", "Mi", "fresh_herbs", "fridge", "best_before"),
    "fresh_rosemary": (
        "Frischer Rosmarin",
        "Fresh rosemary",
        "Fr",
        "Fr",
        "fresh_herbs",
        "fridge",
        "best_before",
    ),
    "fresh_thyme": (
        "Frischer Thymian",
        "Fresh thyme",
        "Fr",
        "Fr",
        "fresh_herbs",
        "fridge",
        "best_before",
    ),
    "blueberries": ("Heidelbeeren", "Blueberries", "He", "Bl", "fruit", "fridge", "best_before"),
    "raspberries": ("Himbeeren", "Raspberries", "Hi", "Ra", "fruit", "fridge", "best_before"),
    "blackberries": ("Brombeeren", "Blackberries", "Br", "Bl", "fruit", "fridge", "best_before"),
    "red_currants": (
        "Johannisbeeren",
        "Red currants",
        "Jo",
        "Re",
        "fruit",
        "fridge",
        "best_before",
    ),
    "strawberries": ("Erdbeeren", "Strawberries", "Er", "St", "fruit", "fridge", "best_before"),
    "walnuts": ("Walnüsse", "Walnuts", "Wa", "Wa", "nuts_dried_fruit", "pantry", "best_before"),
    "hazelnuts": (
        "Haselnüsse",
        "Hazelnuts",
        "Ha",
        "Ha",
        "nuts_dried_fruit",
        "pantry",
        "best_before",
    ),
    "almonds": ("Mandeln", "Almonds", "Ma", "Al", "nuts_dried_fruit", "pantry", "best_before"),
    "cashews": ("Cashews", "Cashews", "Ca", "Ca", "nuts_dried_fruit", "pantry", "best_before"),
    "peanuts": ("Erdnüsse", "Peanuts", "Er", "Pe", "nuts_dried_fruit", "pantry", "best_before"),
    "pistachios": (
        "Pistazien",
        "Pistachios",
        "Pi",
        "Pi",
        "nuts_dried_fruit",
        "pantry",
        "best_before",
    ),
    "pine_nuts": (
        "Pinienkerne",
        "Pine nuts",
        "Pi",
        "Pi",
        "nuts_dried_fruit",
        "pantry",
        "best_before",
    ),
    "trail_mix": (
        "Studentenfutter",
        "Trail mix",
        "St",
        "Tr",
        "nuts_dried_fruit",
        "pantry",
        "best_before",
    ),
    "raisins": ("Rosinen", "Raisins", "Ro", "Ra", "nuts_dried_fruit", "pantry", "best_before"),
    "dates": ("Datteln", "Dates", "Da", "Da", "nuts_dried_fruit", "pantry", "best_before"),
    "dried_cranberries": (
        "Cranberries",
        "Dried cranberries",
        "Cr",
        "Dr",
        "nuts_dried_fruit",
        "pantry",
        "best_before",
    ),
    "dried_apricots": (
        "Getrocknete Aprikosen",
        "Dried apricots",
        "Ge",
        "Dr",
        "nuts_dried_fruit",
        "pantry",
        "best_before",
    ),
    "watermelon": ("Wassermelone", "Watermelon", "Wa", "Wa", "fruit", "pantry", "best_before"),
    "honeydew_melon": (
        "Honigmelone",
        "Honeydew melon",
        "Ho",
        "Ho",
        "fruit",
        "pantry",
        "best_before",
    ),
    "kidney_beans": ("Kidneybohnen", "Kidney beans", "Ki", "Ki", "canned", "pantry", "best_before"),
    "white_beans": ("Weiße Bohnen", "White beans", "We", "Wh", "canned", "pantry", "best_before"),
    "chickpeas": ("Kichererbsen", "Chickpeas", "Ki", "Ch", "canned", "pantry", "best_before"),
    "lentils": ("Linsen", "Lentils", "Li", "Le", "grains_pasta", "pantry", "best_before"),
    "baked_beans": ("Baked Beans", "Baked beans", "Ba", "Ba", "canned", "pantry", "best_before"),
    "olive_oil": ("Olivenöl", "Olive oil", "Ol", "Ol", "oils_vinegar", "pantry", "best_before"),
    "rapeseed_oil": ("Rapsöl", "Rapeseed oil", "Ra", "Ra", "oils_vinegar", "pantry", "best_before"),
    "sunflower_oil": (
        "Sonnenblumenöl",
        "Sunflower oil",
        "So",
        "Su",
        "oils_vinegar",
        "pantry",
        "best_before",
    ),
    "coconut_oil": ("Kokosöl", "Coconut oil", "Ko", "Co", "oils_vinegar", "pantry", "best_before"),
    "sesame_oil": ("Sesamöl", "Sesame oil", "Se", "Se", "oils_vinegar", "pantry", "best_before"),
    "frying_oil": ("Speiseöl", "Cooking oil", "Sp", "Co", "oils_vinegar", "pantry", "best_before"),
    "balsamic_vinegar": (
        "Balsamico",
        "Balsamic vinegar",
        "Ba",
        "Ba",
        "oils_vinegar",
        "pantry",
        "best_before",
    ),
    "apple_cider_vinegar": (
        "Apfelessig",
        "Apple cider vinegar",
        "Ap",
        "Ap",
        "oils_vinegar",
        "pantry",
        "best_before",
    ),
    "white_wine_vinegar": (
        "Weißweinessig",
        "White wine vinegar",
        "We",
        "Wh",
        "oils_vinegar",
        "pantry",
        "best_before",
    ),
    "orange_juice": ("Orangensaft", "Orange juice", "Or", "Or", "drinks", "pantry", "best_before"),
    "apple_spritzer": (
        "Apfelschorle",
        "Apple spritzer",
        "Ap",
        "Ap",
        "drinks",
        "pantry",
        "best_before",
    ),
    "apple_juice": ("Apfelsaft", "Apple juice", "Ap", "Ap", "drinks", "pantry", "best_before"),
    "multivitamin_juice": (
        "Multivitaminsaft",
        "Multivitamin juice",
        "Mu",
        "Mu",
        "drinks",
        "pantry",
        "best_before",
    ),
    "grape_juice": ("Traubensaft", "Grape juice", "Tr", "Gr", "drinks", "pantry", "best_before"),
    "cherry_juice": ("Kirschsaft", "Cherry juice", "Ki", "Ch", "drinks", "pantry", "best_before"),
    "red_wine": ("Rotwein", "Red wine", "Ro", "Re", "alcohol", "pantry", "best_before"),
    "white_wine": ("Weißwein", "White wine", "We", "Wh", "alcohol", "pantry", "best_before"),
    "rose_wine": ("Roséwein", "Rosé wine", "Ro", "Ro", "alcohol", "pantry", "best_before"),
    "sparkling_wine": ("Sekt", "Sparkling wine", "Se", "Sp", "alcohol", "pantry", "best_before"),
    "tortellini": ("Tortellini", "Tortellini", "To", "To", "fresh_pasta", "fridge", "best_before"),
    "ravioli": ("Ravioli", "Ravioli", "Ra", "Ra", "fresh_pasta", "fridge", "best_before"),
    "spaetzle": ("Spätzle", "Spätzle", "Sp", "Sp", "fresh_pasta", "fridge", "best_before"),
    "maultaschen": (
        "Maultaschen",
        "Maultaschen",
        "Ma",
        "Ma",
        "fresh_pasta",
        "fridge",
        "best_before",
    ),
    "schupfnudeln": (
        "Schupfnudeln",
        "Schupfnudeln",
        "Sc",
        "Sc",
        "fresh_pasta",
        "fridge",
        "best_before",
    ),
    "gnocchi": ("Gnocchi", "Gnocchi", "Gn", "Gn", "fresh_pasta", "fridge", "best_before"),
    "puff_pastry": (
        "Blätterteig",
        "Puff pastry",
        "Bl",
        "Pu",
        "fresh_pasta",
        "fridge",
        "best_before",
    ),
    "pizza_dough": ("Pizzateig", "Pizza dough", "Pi", "Pi", "fresh_pasta", "fridge", "best_before"),
    "flammkuchen_dough": (
        "Flammkuchenteig",
        "Flammkuchen dough",
        "Fl",
        "Fl",
        "fresh_pasta",
        "fridge",
        "best_before",
    ),
    "shortcrust_dough": (
        "Mürbeteig",
        "Shortcrust pastry",
        "Mü",
        "Sh",
        "fresh_pasta",
        "fridge",
        "best_before",
    ),
    "yeast_dough": ("Hefeteig", "Yeast dough", "He", "Ye", "fresh_pasta", "fridge", "best_before"),
    "iceberg_lettuce": (
        "Eisbergsalat",
        "Iceberg lettuce",
        "Ei",
        "Ic",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "butterhead_lettuce": (
        "Kopfsalat",
        "Butterhead lettuce",
        "Ko",
        "Bu",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "romaine_lettuce": (
        "Römersalat",
        "Romaine lettuce",
        "Rö",
        "Ro",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "lambs_lettuce": (
        "Feldsalat",
        "Lamb's lettuce",
        "Fe",
        "La",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "mixed_salad": ("Salatmix", "Mixed salad", "Sa", "Mi", "vegetables", "fridge", "best_before"),
    "rocket": ("Rucola", "Rocket", "Ru", "Ro", "vegetables", "fridge", "best_before"),
    "white_cabbage": (
        "Weißkohl",
        "White cabbage",
        "We",
        "Wh",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "red_cabbage": ("Rotkohl", "Red cabbage", "Ro", "Re", "vegetables", "fridge", "best_before"),
    "pointed_cabbage": (
        "Spitzkohl",
        "Pointed cabbage",
        "Sp",
        "Po",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "savoy_cabbage": (
        "Wirsing",
        "Savoy cabbage",
        "Wi",
        "Sa",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "napa_cabbage": (
        "Chinakohl",
        "Napa cabbage",
        "Ch",
        "Na",
        "vegetables",
        "fridge",
        "best_before",
    ),
    "lyoner": ("Lyoner", "Lyoner", "Ly", "Ly", "cold_cuts", "fridge", "best_before"),
    "fleischwurst": (
        "Fleischwurst",
        "Fleischwurst",
        "Fl",
        "Fl",
        "cold_cuts",
        "fridge",
        "best_before",
    ),
    "liver_sausage": (
        "Leberwurst",
        "Liver sausage",
        "Le",
        "Li",
        "cold_cuts",
        "fridge",
        "best_before",
    ),
    "turkey_slices": (
        "Putenaufschnitt",
        "Turkey slices",
        "Pu",
        "Tu",
        "cold_cuts",
        "fridge",
        "best_before",
    ),
    "chicken_slices": (
        "Hähnchenaufschnitt",
        "Chicken slices",
        "Hä",
        "Ch",
        "cold_cuts",
        "fridge",
        "best_before",
    ),
    "ham": ("Schinken", "Ham", "Sc", "Ha", "cold_cuts", "fridge", "best_before"),
    "salami": ("Salami", "Salami", "Sa", "Sa", "cold_cuts", "fridge", "best_before"),
    "mortadella": ("Mortadella", "Mortadella", "Mo", "Mo", "cold_cuts", "fridge", "best_before"),
    "crackers": ("Cracker", "Crackers", "Cr", "Cr", "snacks", "pantry", "best_before"),
    "peanut_puffs": ("Erdnussflips", "Peanut puffs", "Er", "Pe", "snacks", "pantry", "best_before"),
    "popcorn": ("Popcorn", "Popcorn", "Po", "Po", "snacks", "pantry", "best_before"),
    "pretzel_sticks": (
        "Salzstangen",
        "Pretzel sticks",
        "Sa",
        "Pr",
        "snacks",
        "pantry",
        "best_before",
    ),
    "applesauce": ("Apfelmus", "Applesauce", "Ap", "Ap", "canned", "pantry", "best_before"),
    "canned_peaches": (
        "Pfirsiche (Dose)",
        "Canned peaches",
        "Pf",
        "Ca",
        "canned",
        "pantry",
        "best_before",
    ),
    "canned_pineapple": (
        "Ananas (Dose)",
        "Canned pineapple",
        "An",
        "Ca",
        "canned",
        "pantry",
        "best_before",
    ),
    "canned_peas": ("Erbsen (Dose)", "Canned peas", "Er", "Ca", "canned", "pantry", "best_before"),
    "canned_mushrooms": (
        "Champignons (Dose)",
        "Canned mushrooms",
        "Ch",
        "Ca",
        "canned",
        "pantry",
        "best_before",
    ),
    "beetroot": ("Rote Bete", "Beetroot", "Ro", "Be", "canned", "pantry", "best_before"),
    "corn_can": ("Mais (Dose)", "Sweetcorn", "Ma", "Co", "canned", "pantry", "best_before"),
    "canned_ravioli": (
        "Dosenravioli",
        "Canned ravioli",
        "Do",
        "Ca",
        "canned",
        "pantry",
        "best_before",
    ),
    "canned_stew": ("Doseneintopf", "Canned stew", "Do", "Ca", "canned", "pantry", "best_before"),
    "veggie_mince": (
        "Veggie-Hack",
        "Veggie mince",
        "Ve",
        "Ve",
        "plant_protein",
        "fridge",
        "best_before",
    ),
    "veggie_burger": (
        "Veggie-Burger",
        "Veggie burger",
        "Ve",
        "Ve",
        "plant_protein",
        "fridge",
        "best_before",
    ),
    "veggie_sausage": (
        "Veggie-Wurst",
        "Veggie sausage",
        "Ve",
        "Ve",
        "plant_protein",
        "fridge",
        "best_before",
    ),
    "veggie_slices": (
        "Veggie-Aufschnitt",
        "Veggie slices",
        "Ve",
        "Ve",
        "plant_protein",
        "fridge",
        "best_before",
    ),
    "seitan": ("Seitan", "Seitan", "Se", "Se", "plant_protein", "fridge", "best_before"),
    "tofu": ("Tofu", "Tofu", "To", "To", "plant_protein", "fridge", "best_before"),
}

RETIRED_UMBRELLA_KEYS = (
    "spices",
    "soft_drinks",
    "tea",
    "herbs",
    "nuts",
    "dried_fruit",
    "berries",
    "melon",
    "beans_can",
    "canned_food",
    "canned_vegetables",
    "canned_fruit",
    "canned_meal",
    "fresh_pasta",
    "cold_cuts",
    "meat_substitute",
    "oil",
    "vinegar",
    "juice",
    "wine",
    "salad",
    "cabbage",
    "salty_snacks",
)

CUSTOM_FALLBACKS: dict[str, tuple[str, str]] = {
    "spices": ("spices", "pantry"),
    "soft_drinks": ("drinks", "pantry"),
}


@dataclass(frozen=True)
class _Rule:
    target: str
    match: tuple[str, ...]
    strip: tuple[str, ...]


RULES: dict[str, tuple[_Rule, ...]] = {
    "spices": (
        _Rule("cayenne_pepper", ("cayenne*",), ("cayennepfeffer", "cayenne pepper", "cayenne")),
        _Rule(
            "black_pepper",
            (
                "black pepper",
                "schwarzer pfeffer",
                "weisser pfeffer",
                "pfefferkorner",
                "pfeffer",
                "pepper",
            ),
            ("black pepper", "pfeffer", "pepper"),
        ),
        _Rule(
            "paprika_powder",
            ("paprika*", "gewurzpaprika"),
            ("paprikapulver", "paprika powder", "paprika"),
        ),
        _Rule("cinnamon", ("zimt*", "cinnamon*"), ("cinnamon", "zimt")),
        _Rule("curry_powder", ("curry*",), ("currypulver", "curry powder", "curry")),
        _Rule("oregano", ("oregano*",), ("oregano",)),
        _Rule("cumin", ("kreuzkummel*", "cumin*"), ("kreuzkummel", "cumin")),
        _Rule(
            "turmeric", ("kurkuma*", "curcuma*", "turmeric*"), ("kurkuma", "curcuma", "turmeric")
        ),
        _Rule("nutmeg", ("muskat*", "nutmeg*"), ("muskatnuss", "muskat", "nutmeg")),
        _Rule("cardamom", ("kardamom*", "cardamom*"), ("kardamom", "cardamom")),
        _Rule("cloves", ("gewurznelke*", "nelke*", "clove*"), ("gewurznelken", "nelken", "cloves")),
        _Rule("saffron", ("safran*", "saffron*"), ("safran", "saffron")),
        _Rule("marjoram", ("majoran*", "marjoram*"), ("majoran", "marjoram")),
        _Rule("thyme", ("thymian*", "thyme*"), ("thymian", "thyme")),
        _Rule("rosemary", ("rosmarin*", "rosemary*"), ("rosmarin", "rosemary")),
        _Rule(
            "bay_leaves",
            ("lorbeer*", "bay leaves", "bay leaf", "bay"),
            ("lorbeerblatter", "lorbeerblatt", "lorbeer", "bay leaves", "bay leaf", "bay"),
        ),
        _Rule("caraway", ("kummel*", "caraway*"), ("kummel", "caraway")),
        _Rule(
            "coriander_spice",
            ("koriander*", "coriander*"),
            ("koriander gewurz", "coriander spice", "koriander", "coriander"),
        ),
        _Rule("chili_powder", ("chili*", "chilli*"), ("chilipulver", "chili powder", "chili")),
        _Rule(
            "garlic_powder",
            ("knoblauch*", "garlic*"),
            ("knoblauchpulver", "garlic powder", "knoblauch", "garlic"),
        ),
        _Rule(
            "onion_powder",
            ("zwiebel*", "onion*"),
            ("zwiebelpulver", "onion powder", "zwiebel", "onion"),
        ),
        _Rule("herb_salt", ("krautersalz*", "herb salt*"), ("krautersalz", "herb salt")),
        _Rule("salt", ("salz", "meersalz", "jodsalz", "speisesalz", "salt"), ("salz", "salt")),
        _Rule(
            "vanilla_pod",
            ("vanille*", "vanilla*"),
            ("vanilleschote", "vanilla pod", "vanille", "vanilla"),
        ),
        _Rule("garam_masala", ("garam masala*",), ("garam masala",)),
        _Rule("ras_el_hanout", ("ras el hanout*",), ("ras el hanout",)),
        _Rule(
            "herbes_de_provence",
            ("krauter der provence", "herbes de provence", "provence"),
            ("krauter der provence", "herbes de provence", "provence"),
        ),
        _Rule("allspice", ("piment*", "allspice*"), ("piment", "allspice")),
        _Rule(
            "star_anise",
            ("sternanis*", "anis*", "star anise*", "anise*"),
            ("sternanis", "star anise", "anis", "anise"),
        ),
        _Rule("sage", ("salbei*", "sage*"), ("salbei", "sage")),
        _Rule("savory", ("bohnenkraut*", "savory*"), ("bohnenkraut", "savory")),
        _Rule("tarragon", ("estragon*", "tarragon*"), ("estragon", "tarragon")),
        _Rule(
            "juniper_berries",
            ("wacholder*", "juniper*"),
            ("wacholderbeeren", "wacholder", "juniper berries"),
        ),
    ),
    "soft_drinks": (
        _Rule(
            "paulaner_spezi",
            ("paulaner spezi*", "paul spezi*"),
            ("paulaner spezi", "paul spezi"),
        ),
        _Rule("mezzo_mix", ("mezzo mix*", "mezzomix*"), ("mezzo mix", "mezzomix")),
        _Rule("fritz_kola", ("fritz kola*", "fritz cola*"), ("fritz kola", "fritz cola")),
        _Rule("afri_cola", ("afri cola*", "afri kola*"), ("afri cola", "afri kola")),
        _Rule("coca_cola", ("coca cola*", "cocacola*", "coke*"), ("coca cola", "cocacola", "coke")),
        _Rule("pepsi", ("pepsi*",), ("pepsi cola", "pepsi")),
        _Rule("dr_pepper", ("dr pepper*",), ("dr pepper",)),
        _Rule("fanta", ("fanta*",), ("fanta",)),
        _Rule("sprite", ("sprite*",), ("sprite",)),
        _Rule("red_bull", ("red bull*",), ("red bull",)),
        _Rule("monster_energy", ("monster*",), ("monster energy", "monster")),
        _Rule("fuze_tea", ("fuze tea*", "fuzetea*"), ("fuze tea", "fuzetea")),
        _Rule(
            "lipton_ice_tea",
            ("lipton*",),
            ("lipton ice tea", "lipton iced tea", "lipton eistee", "lipton"),
        ),
        _Rule("schweppes", ("schweppes*",), ("schweppes",)),
        _Rule("bionade", ("bionade*",), ("bionade",)),
        _Rule("club_mate", ("club mate*",), ("club mate",)),
        _Rule("spezi", ("spezi*", "cola mix*", "schwip schwap*"), ("spezi", "cola mix")),
        _Rule("cola", ("cola",), ("cola",)),
        _Rule(
            "iced_tea",
            ("eistee*", "ice tea*", "iced tea*"),
            ("eistee", "iced tea", "ice tea"),
        ),
        _Rule("energy_drink", ("energy*",), ("energy drink", "energydrink", "energy")),
        _Rule(
            "tonic_water",
            ("tonic*", "bitter lemon*", "ginger ale*"),
            ("tonic water", "tonic"),
        ),
        _Rule("mate", ("mate", "mate tee", "mio mio*"), ("mate drink", "mate tee", "mate")),
        _Rule(
            "orange_soda",
            ("orangenlimo*", "orange soda*"),
            ("orangenlimonade", "orangenlimo", "orange soda"),
        ),
        _Rule(
            "lemon_soda",
            ("zitronenlimo*", "lemonade*", "limonade*", "limo"),
            ("zitronenlimonade", "zitronenlimo", "lemonade", "limonade", "limo"),
        ),
    ),
    "tea": (
        _Rule(
            "black_tea",
            ("schwarztee*", "schwarzer tee*", "black tea*", "earl grey*", "darjeeling*", "assam*"),
            ("schwarztee", "schwarzer tee", "black tea"),
        ),
        _Rule(
            "green_tea",
            ("gruntee*", "gruner tee*", "green tea*", "matcha*"),
            ("gruntee", "gruner tee", "green tea"),
        ),
        _Rule("herbal_tea", ("krautertee*", "herbal tea*"), ("krautertee", "herbal tea")),
        _Rule(
            "peppermint_tea",
            ("pfefferminz*", "minz*", "peppermint*"),
            ("pfefferminztee", "minztee", "peppermint tea", "pfefferminz", "minze"),
        ),
        _Rule(
            "chamomile_tea",
            ("kamille*", "chamomile*"),
            ("kamillentee", "chamomile tea", "kamille"),
        ),
        _Rule("fruit_tea", ("fruchtetee*", "fruit tea*"), ("fruchtetee", "fruit tea")),
        _Rule(
            "rooibos_tea",
            ("rooibos*", "rotbusch*"),
            ("rooibostee", "rotbuschtee", "rooibos tea", "rooibos"),
        ),
        _Rule("chai_tea", ("chai*",), ("chai tee", "chai tea", "chai")),
    ),
    "herbs": (
        _Rule("basil", ("basilikum*", "basil*"), ("basilikum", "basil")),
        _Rule("parsley", ("petersilie*", "parsley*"), ("petersilie", "parsley")),
        _Rule("chives", ("schnittlauch*", "chive*"), ("schnittlauch", "chives")),
        _Rule(
            "fresh_coriander",
            ("frischer koriander*", "fresh coriander*", "koriander*", "coriander*", "cilantro*"),
            ("frischer koriander", "fresh coriander", "koriander", "coriander"),
        ),
        _Rule("dill", ("dill*",), ("dill",)),
        _Rule("mint", ("pfefferminze*", "minze*", "mint*"), ("minze", "mint")),
        _Rule(
            "fresh_rosemary",
            ("frischer rosmarin*", "fresh rosemary*", "rosmarin*", "rosemary*"),
            ("frischer rosmarin", "fresh rosemary", "rosmarin", "rosemary"),
        ),
        _Rule(
            "fresh_thyme",
            ("frischer thymian*", "fresh thyme*", "thymian*", "thyme*"),
            ("frischer thymian", "fresh thyme", "thymian", "thyme"),
        ),
    ),
    "berries": (
        _Rule(
            "blueberries",
            ("heidelbeer*", "blaubeer*", "blueberr*"),
            ("heidelbeeren", "blaubeeren", "blueberries"),
        ),
        _Rule("raspberries", ("himbeer*", "raspberr*"), ("himbeeren", "raspberries")),
        _Rule("blackberries", ("brombeer*", "blackberr*"), ("brombeeren", "blackberries")),
        _Rule(
            "red_currants",
            ("johannisbeer*", "red currant*", "currant*"),
            ("johannisbeeren", "red currants"),
        ),
        _Rule("strawberries", ("erdbeer*", "strawberr*"), ("erdbeeren", "strawberries")),
    ),
    "nuts": (
        _Rule("walnuts", ("walnuss*", "walnut*"), ("walnusse", "walnuts")),
        _Rule("hazelnuts", ("haselnuss*", "hazelnut*"), ("haselnusse", "hazelnuts")),
        _Rule("almonds", ("mandel*", "almond*"), ("mandeln", "almonds")),
        _Rule("cashews", ("cashew*",), ("cashewkerne", "cashews")),
        _Rule("peanuts", ("erdnuss*", "peanut*"), ("erdnusse", "peanuts")),
        _Rule("pistachios", ("pistazi*", "pistachio*"), ("pistazien", "pistachios")),
        _Rule("pine_nuts", ("pinien*", "pine nut*"), ("pinienkerne", "pine nuts")),
        _Rule(
            "trail_mix",
            ("studentenfutter*", "nussmix*", "nuss frucht*", "trail mix*"),
            ("studentenfutter", "trail mix"),
        ),
    ),
    "dried_fruit": (
        _Rule("raisins", ("rosinen*", "sultaninen*", "raisin*"), ("rosinen", "raisins")),
        _Rule("dates", ("datteln*", "dattel", "dates", "date"), ("datteln", "dates")),
        _Rule(
            "dried_cranberries",
            ("cranberr*", "dried cranberr*"),
            ("dried cranberries", "cranberries"),
        ),
        _Rule(
            "dried_apricots",
            ("getrocknete aprikosen*", "aprikos*", "dried apricot*", "apricot*"),
            ("getrocknete aprikosen", "dried apricots", "aprikosen"),
        ),
    ),
    "melon": (
        _Rule("watermelon", ("wasser*", "watermelon*"), ("wassermelone", "watermelon")),
        _Rule(
            "honeydew_melon",
            ("honig*", "galia*", "cantaloupe*", "zuckermelone*", "honeydew*"),
            ("honigmelone", "honeydew melon"),
        ),
    ),
    "beans_can": (
        _Rule("kidney_beans", ("kidney*",), ("kidneybohnen", "kidney beans")),
        _Rule("white_beans", ("weisse bohnen*", "white bean*"), ("weisse bohnen", "white beans")),
        _Rule("chickpeas", ("kichererbsen*", "chickpea*"), ("kichererbsen", "chickpeas")),
        _Rule("lentils", ("linsen*", "lentil*"), ("linsen", "lentils")),
        _Rule("baked_beans", ("baked bean*",), ("baked beans",)),
    ),
    "oil": (
        _Rule("olive_oil", ("oliven*", "olive*"), ("olivenol", "olive oil")),
        _Rule("rapeseed_oil", ("raps*", "rapeseed*", "canola*"), ("rapsol", "rapeseed oil")),
        _Rule(
            "sunflower_oil",
            ("sonnenblumen*", "sunflower*"),
            ("sonnenblumenol", "sunflower oil"),
        ),
        _Rule("coconut_oil", ("kokos*", "coconut*"), ("kokosol", "coconut oil")),
        _Rule("sesame_oil", ("sesam*", "sesame*"), ("sesamol", "sesame oil")),
        _Rule(
            "frying_oil",
            ("frittier*", "speise*", "pflanzen*", "cooking oil*", "frying oil*", "vegetable oil*"),
            ("speiseol", "cooking oil"),
        ),
    ),
    "vinegar": (
        _Rule(
            "balsamic_vinegar",
            ("balsamico*", "aceto balsamico*", "balsamic*"),
            ("balsamico", "balsamic vinegar"),
        ),
        _Rule(
            "apple_cider_vinegar",
            ("apfel*", "apple*"),
            ("apfelessig", "apple cider vinegar"),
        ),
        _Rule(
            "white_wine_vinegar",
            ("weisswein*", "wein*", "branntwein*", "white wine*"),
            ("weissweinessig", "white wine vinegar"),
        ),
    ),
    "juice": (
        _Rule(
            "apple_spritzer",
            ("apfelschorle*", "fruchtschorle*", "schorle*", "apple spritzer*"),
            ("apfelschorle", "apple spritzer", "schorle"),
        ),
        _Rule(
            "orange_juice",
            ("orange*", "o saft*"),
            ("orangensaft", "orange juice", "o saft"),
        ),
        _Rule("apple_juice", ("apfel*", "apple*"), ("apfelsaft", "apple juice")),
        _Rule(
            "multivitamin_juice",
            ("multi*",),
            ("multivitaminsaft", "multivitamin juice", "multisaft"),
        ),
        _Rule("grape_juice", ("traube*", "grape*"), ("traubensaft", "grape juice")),
        _Rule("cherry_juice", ("kirsch*", "cherry*"), ("kirschsaft", "cherry juice")),
    ),
    "wine": (
        _Rule("red_wine", ("rotwein*", "red wine*"), ("rotwein", "red wine")),
        _Rule("white_wine", ("weisswein*", "white wine*"), ("weisswein", "white wine")),
        _Rule("rose_wine", ("rosewein*", "rose"), ("rosewein", "rose wine", "rose")),
        _Rule(
            "sparkling_wine",
            ("sekt*", "prosecco*", "champagner*", "champagne*", "cava*", "sparkling wine*"),
            ("sekt", "sparkling wine"),
        ),
    ),
    "fresh_pasta": (
        _Rule("tortellini", ("tortellini*",), ("tortellini",)),
        _Rule("ravioli", ("ravioli*",), ("ravioli",)),
        _Rule("spaetzle", ("spatzle*", "spaetzle*"), ("spatzle", "spaetzle")),
        _Rule("maultaschen", ("maultaschen*",), ("maultaschen",)),
        _Rule("schupfnudeln", ("schupfnudeln*",), ("schupfnudeln",)),
        _Rule("gnocchi", ("gnocchi*",), ("gnocchi",)),
    ),
    "puff_pastry": (
        _Rule("pizza_dough", ("pizzateig*", "pizza dough*"), ("pizzateig", "pizza dough")),
        _Rule(
            "flammkuchen_dough",
            ("flammkuchen*",),
            ("flammkuchenteig", "flammkuchen dough"),
        ),
        _Rule(
            "shortcrust_dough",
            ("murbeteig*", "quicheteig*", "shortcrust*"),
            ("murbeteig", "quicheteig", "shortcrust pastry"),
        ),
        _Rule("yeast_dough", ("hefeteig*", "yeast dough*"), ("hefeteig", "yeast dough")),
        _Rule("puff_pastry", ("blatterteig*", "puff pastry*"), ("blatterteig", "puff pastry")),
    ),
    "salad": (
        _Rule("iceberg_lettuce", ("eisberg*", "iceberg*"), ("eisbergsalat", "iceberg lettuce")),
        _Rule(
            "butterhead_lettuce",
            ("kopfsalat*", "butterhead*"),
            ("kopfsalat", "butterhead lettuce"),
        ),
        _Rule(
            "romaine_lettuce",
            ("romana*", "romer*", "salatherzen*", "romaine*"),
            ("romersalat", "romaine lettuce", "romanasalat"),
        ),
        _Rule(
            "lambs_lettuce",
            ("feldsalat*", "lamb s lettuce*", "lambs lettuce*"),
            ("feldsalat", "lamb s lettuce"),
        ),
        _Rule(
            "mixed_salad",
            ("salatmix*", "salatcup*", "mix", "mixed salad*"),
            ("salatmix", "mixed salad", "mix"),
        ),
        _Rule("rocket", ("rucola*", "rauke*", "rocket*", "arugula*"), ("rucola", "rocket")),
    ),
    "cabbage": (
        _Rule(
            "white_cabbage",
            ("weisskohl*", "kraut", "white cabbage*"),
            ("weisskohl", "white cabbage"),
        ),
        _Rule(
            "red_cabbage", ("rotkohl*", "blaukraut*", "red cabbage*"), ("rotkohl", "red cabbage")
        ),
        _Rule(
            "pointed_cabbage", ("spitzkohl*", "pointed cabbage*"), ("spitzkohl", "pointed cabbage")
        ),
        _Rule("savoy_cabbage", ("wirsing*", "savoy*"), ("wirsing", "savoy cabbage")),
        _Rule("napa_cabbage", ("chinakohl*", "napa*"), ("chinakohl", "napa cabbage")),
    ),
    "cold_cuts": (
        _Rule("lyoner", ("lyoner*", "bologna*"), ("lyoner",)),
        _Rule("fleischwurst", ("fleischwurst*",), ("fleischwurst",)),
        _Rule("liver_sausage", ("leberwurst*", "liver sausage*"), ("leberwurst", "liver sausage")),
        _Rule("turkey_slices", ("pute*", "turkey*"), ("putenaufschnitt", "turkey slices")),
        _Rule(
            "chicken_slices",
            ("hahnchen*", "geflugel*", "chicken*"),
            ("hahnchenaufschnitt", "chicken slices"),
        ),
        _Rule("ham", ("kochschinken*", "schinken*", "ham"), ("schinken", "ham")),
        _Rule("salami", ("salami*",), ("salami",)),
        _Rule("mortadella", ("mortadella*",), ("mortadella",)),
    ),
    "salty_snacks": (
        _Rule("crackers", ("cracker*", "kracker*"), ("cracker", "crackers")),
        _Rule(
            "peanut_puffs",
            ("erdnussflips*", "erdnusslocken*", "flips*", "peanut puff*"),
            ("erdnussflips", "peanut puffs"),
        ),
        _Rule("popcorn", ("popcorn*",), ("popcorn",)),
        _Rule("pretzel_sticks", ("*",), ("salzstangen", "pretzel sticks")),
    ),
    "canned_fruit": (
        _Rule("applesauce", ("apfelmus*", "apfelmark*", "applesauce*"), ("apfelmus", "applesauce")),
        _Rule(
            "canned_peaches",
            ("pfirsich*", "peach*"),
            ("pfirsiche dose", "canned peaches", "pfirsiche", "pfirsich"),
        ),
        _Rule(
            "canned_pineapple",
            ("ananas*", "pineapple*"),
            ("ananas dose", "canned pineapple", "ananas"),
        ),
    ),
    "canned_vegetables": (
        _Rule(
            "canned_peas",
            ("erbsen*", "pea", "peas"),
            ("erbsen dose", "canned peas", "erbsen"),
        ),
        _Rule(
            "canned_mushrooms",
            ("champignon*", "mushroom*"),
            ("champignons dose", "canned mushrooms", "champignons"),
        ),
        _Rule("beetroot", ("rote bet*", "beetroot*"), ("rote bete", "rote beete", "beetroot")),
        _Rule("corn_can", ("mais*", "sweetcorn*", "corn"), ("mais dose", "sweetcorn", "mais")),
    ),
    "canned_meal": (
        _Rule(
            "canned_ravioli",
            ("ravioli*", "dosenravioli*"),
            ("dosenravioli", "canned ravioli", "ravioli"),
        ),
        _Rule(
            "canned_stew",
            ("*eintopf", "*suppe", "eintopf*", "suppe*", "chili*", "stew*"),
            ("doseneintopf", "canned stew", "eintopf"),
        ),
    ),
    "meat_substitute": (
        _Rule(
            "veggie_mince",
            ("vegetarisches hack*", "veganes hack*", "veggie hack*", "hack*", "mince*"),
            ("veggie hack", "veggie mince"),
        ),
        _Rule(
            "veggie_burger",
            ("veggie burger*", "veganer burger*", "burger*"),
            ("veggie burger",),
        ),
        _Rule(
            "veggie_sausage",
            ("veggie wurst*", "vegane wurst*", "wurst*", "wurstchen*", "sausage*"),
            ("veggie wurst", "veggie sausage"),
        ),
        _Rule(
            "veggie_slices",
            ("veggie aufschnitt*", "veganer aufschnitt*", "aufschnitt*", "slices*"),
            ("veggie aufschnitt", "veggie slices"),
        ),
        _Rule("seitan", ("seitan*",), ("seitan",)),
        _Rule("tofu", ("tofu*", "*tofu"), ("tofu",)),
    ),
}


def _food_id(key: str) -> UUID:
    return uuid5(SPEIS_NAMESPACE, key)


def _tile_label(name: str) -> str:
    letters = [char for char in name if char.isalpha()]
    return "".join(letters[:2]).capitalize() if letters else "?"


def _clean_variant(text: str | None) -> str | None:
    if text is None:
        return None
    cleaned = " ".join(text.split())
    return cleaned or None


def _norm_with_spans(text: str) -> tuple[str, list[int]]:
    """Normalizes accents/umlauts/ß/punctuation while tracking source end-offsets."""
    chars: list[str] = []
    ends: list[int] = []
    for idx, ch in enumerate(text):
        end = idx + 1
        if ch.lower() == "ß":
            chars.extend(("s", "s"))
            ends.extend((end, end))
            continue
        if ch in STRIP_PUNCTUATION or ch.isspace():
            if chars and chars[-1] != " ":
                chars.append(" ")
                ends.append(end)
            continue
        for decomposed in unicodedata.normalize("NFKD", ch):
            if unicodedata.combining(decomposed):
                continue
            if decomposed.isspace():
                if chars and chars[-1] != " ":
                    chars.append(" ")
                    ends.append(end)
            else:
                chars.append(decomposed.lower())
                ends.append(end)
    if chars and chars[-1] == " ":
        chars.pop()
        ends.pop()
    return "".join(chars), ends


def _matches_pattern(norm: str, pattern: str) -> bool:
    if pattern == "*":
        return bool(norm)
    words = norm.split()
    if pattern.startswith("*"):
        suffix = pattern[1:]
        return any(word.endswith(suffix) for word in words)
    if pattern.endswith("*"):
        prefix = pattern[:-1]
        return norm.startswith(prefix) or any(word.startswith(prefix) for word in words)
    return f" {pattern} " in f" {norm} "


def _strip_prefix(
    original: str, norm: str, ends: list[int], prefixes: tuple[str, ...]
) -> str | None:
    for prefix in sorted(prefixes, key=len, reverse=True):
        if norm == prefix:
            return None
        if norm.startswith(prefix + " "):
            cut = ends[len(prefix) - 1]
            remainder = original[cut:].lstrip(STRIP_LEADING)
            cleaned = _clean_variant(remainder)
            return cleaned[:MAX_VARIANT_LENGTH].strip() or None if cleaned else None
    cleaned = _clean_variant(original)
    return cleaned[:MAX_VARIANT_LENGTH].strip() or None if cleaned else None


def _match_rule(source_key: str, variant: str) -> tuple[str, str | None] | None:
    rules = RULES.get(source_key)
    if not rules:
        return None
    norm, ends = _norm_with_spans(variant)
    if not norm:
        return None
    for rule in rules:
        if any(_matches_pattern(norm, pattern) for pattern in rule.match):
            meta = TARGET_FOODS[rule.target]
            name_de, _ = _norm_with_spans(meta[0])
            name_en, _ = _norm_with_spans(meta[1])
            if norm in (name_de, name_en):
                return rule.target, None
            return rule.target, _strip_prefix(variant, norm, ends, (*rule.strip, name_de, name_en))
    return None


def upgrade() -> None:
    db = op.get_bind()
    op.execute(
        """lock table foods, food_habits, food_price_habits, food_terms, lots, lot_prices,
           shopping_entries, recipe_ingredients, barcode_aliases, receipt_aliases, events
           in share row exclusive mode"""
    )

    source_id_to_key: dict[UUID, str] = {
        _food_id(key): key for key in (*RETIRED_UMBRELLA_KEYS, "puff_pastry")
    }
    source_ids = list(source_id_to_key)
    retired_ids = {_food_id(key) for key in RETIRED_UMBRELLA_KEYS}
    seeded_targets: set[str] = set()
    custom_cache: dict[tuple[UUID, str], UUID] = {}
    migrated_targets: dict[tuple[UUID, UUID], set[UUID]] = defaultdict(set)

    def ensure_target_food(target_key: str) -> UUID:
        target_id = _food_id(target_key)
        if target_key in seeded_targets:
            return target_id
        name_de, name_en, short_de, short_en, category, location_kind, date_kind = TARGET_FOODS[
            target_key
        ]
        db.execute(
            text("""
                insert into foods (id, key, name_de, name_en, short_de, short_en,
                                   category, location_kind, date_kind)
                values (:id, :key, :name_de, :name_en, :short_de, :short_en,
                        :category, :location_kind, :date_kind)
                on conflict (id) do nothing
            """),
            {
                "id": target_id,
                "key": target_key,
                "name_de": name_de,
                "name_en": name_en,
                "short_de": short_de,
                "short_en": short_en,
                "category": category,
                "location_kind": location_kind,
                "date_kind": date_kind,
            },
        )
        if db.scalar(text("select key from foods where id = :id"), {"id": target_id}) != target_key:
            raise RuntimeError(f"The shared food ID for {target_key} is already in use")
        seeded_targets.add(target_key)
        return target_id

    def get_or_create_custom_food(household_id: UUID, source_key: str, name: str) -> UUID:
        cache_key = (household_id, name.casefold())
        if cache_key in custom_cache:
            return custom_cache[cache_key]
        existing = db.scalar(
            text("""
                select id from foods
                where household_id = :household_id
                  and key is null
                  and lower(trim(name_de)) = lower(:name)
                order by id
                limit 1
            """),
            {"household_id": household_id, "name": name},
        )
        if existing is not None:
            custom_cache[cache_key] = existing
            return existing
        category, location_kind = CUSTOM_FALLBACKS[source_key]
        food_id = uuid4()
        short = _tile_label(name)
        db.execute(
            text("""
                insert into foods (id, key, household_id, name_de, name_en, short_de, short_en,
                                   category, location_kind, date_kind)
                values (:id, null, :household_id, :name, :name, :short, :short,
                        :category, :location_kind, 'best_before')
            """),
            {
                "id": food_id,
                "household_id": household_id,
                "name": name,
                "short": short,
                "category": category,
                "location_kind": location_kind,
            },
        )
        db.execute(
            text("""
                insert into food_terms (food_id, household_id, term)
                values (:food_id, :household_id, lower(unaccent(:term)))
                on conflict do nothing
            """),
            {"food_id": food_id, "household_id": household_id, "term": name},
        )
        custom_cache[cache_key] = food_id
        return food_id

    def resolve_destination(
        household_id: UUID, source_id: UUID, variant: str | None
    ) -> tuple[UUID, str | None] | None:
        source_key = source_id_to_key.get(source_id)
        if source_key is None:
            return None
        cleaned = _clean_variant(variant)
        if cleaned is None:
            return None
        matched = _match_rule(source_key, cleaned)
        if matched is not None:
            target_key, new_variant = matched
            target_id = ensure_target_food(target_key)
            if target_id == source_id and new_variant == variant:
                return None
            return target_id, new_variant
        if source_key in CUSTOM_FALLBACKS:
            return get_or_create_custom_food(household_id, source_key, cleaned), None
        return None

    # Undo restores whole rows. A pre-merge snapshot would overwrite the other
    # contributors to the combined lot or shopping entry.
    merged_lots: set[tuple[UUID, str, str, str | None, str | None]] = set()
    merged_entries: set[tuple[UUID, str, str | None]] = set()
    merged_food_ids: set[UUID] = set()

    # 1. Lots (conflict-safe merge on natural key)
    lot_rows = db.execute(
        text("""
            select id, household_id, food_id, location_id, expires_on, variant,
                   units, level, date_kind, opened_on, needs_review, estimated,
                   added_by, added_at, last_confirmed_at, last_confirmed_by,
                   barcode, receipt_text
            from lots
            where food_id = any(:source_ids) and variant is not null
            order by household_id, added_at, id
        """),
        {"source_ids": source_ids},
    ).mappings()
    for row in lot_rows:
        resolved = resolve_destination(row["household_id"], row["food_id"], row["variant"])
        if resolved is None:
            continue
        target_id, new_variant = resolved
        migrated_targets[(row["household_id"], row["food_id"])].add(target_id)
        existing = (
            db.execute(
                text("""
                select id, units, level, date_kind, opened_on, needs_review, estimated,
                       added_by, added_at, last_confirmed_at, last_confirmed_by,
                       barcode, receipt_text
                from lots
                where household_id = :household_id
                  and food_id = :food_id
                  and location_id = :location_id
                  and expires_on is not distinct from :expires_on
                  and variant is not distinct from :variant
                  and id <> :self_id
                limit 1
            """),
                {
                    "household_id": row["household_id"],
                    "food_id": target_id,
                    "location_id": row["location_id"],
                    "expires_on": row["expires_on"],
                    "variant": new_variant,
                    "self_id": row["id"],
                },
            )
            .mappings()
            .one_or_none()
        )
        if existing is None:
            db.execute(
                text("update lots set food_id = :food_id, variant = :variant where id = :id"),
                {"food_id": target_id, "variant": new_variant, "id": row["id"]},
            )
            continue
        merged_food_ids.add(target_id)
        merged_lots.add(
            (
                row["household_id"],
                str(target_id),
                str(row["location_id"]),
                row["expires_on"].isoformat() if row["expires_on"] else None,
                new_variant,
            )
        )
        first, second = (
            (row, existing) if row["added_at"] < existing["added_at"] else (existing, row)
        )
        last = row if row["last_confirmed_at"] > existing["last_confirmed_at"] else existing
        opened = [d for d in (existing["opened_on"], row["opened_on"]) if d is not None]
        level = min(existing["level"], row["level"], key=LEVEL_ORDER.__getitem__)
        date_kind = (
            "use_by" if "use_by" in (existing["date_kind"], row["date_kind"]) else "best_before"
        )
        db.execute(
            text("""
                update lots
                set units = :units,
                    level = :level,
                    date_kind = :date_kind,
                    opened_on = :opened_on,
                    needs_review = :needs_review,
                    estimated = :estimated,
                    added_by = :added_by,
                    added_at = :added_at,
                    last_confirmed_at = :last_confirmed_at,
                    last_confirmed_by = :last_confirmed_by,
                    barcode = :barcode,
                    receipt_text = :receipt_text
                where id = :id
            """),
            {
                "id": existing["id"],
                "units": existing["units"] + row["units"],
                "level": level,
                "date_kind": date_kind,
                "opened_on": min(opened) if opened else None,
                "needs_review": existing["needs_review"] or row["needs_review"],
                "estimated": existing["estimated"] and row["estimated"],
                "added_by": first["added_by"],
                "added_at": first["added_at"],
                "last_confirmed_at": last["last_confirmed_at"],
                "last_confirmed_by": last["last_confirmed_by"],
                "barcode": first["barcode"] if first["barcode"] is not None else second["barcode"],
                "receipt_text": (
                    first["receipt_text"]
                    if first["receipt_text"] is not None
                    else second["receipt_text"]
                ),
            },
        )
        db.execute(text("delete from lots where id = :id"), {"id": row["id"]})

    # 2. Lot prices (conflict-safe deduplication on natural key)
    lot_price_rows = db.execute(
        text("""
            select id, household_id, food_id, location_id, expires_on, variant,
                   unit_price_cents, currency, price_source
            from lot_prices
            where food_id = any(:source_ids) and variant is not null
            order by household_id, id
        """),
        {"source_ids": source_ids},
    ).mappings()
    for row in lot_price_rows:
        resolved = resolve_destination(row["household_id"], row["food_id"], row["variant"])
        if resolved is None:
            continue
        target_id, new_variant = resolved
        migrated_targets[(row["household_id"], row["food_id"])].add(target_id)
        existing = (
            db.execute(
                text("""
                select id, price_source
                from lot_prices
                where household_id = :household_id
                  and food_id = :food_id
                  and location_id = :location_id
                  and expires_on is not distinct from :expires_on
                  and variant is not distinct from :variant
                  and id <> :self_id
                limit 1
            """),
                {
                    "household_id": row["household_id"],
                    "food_id": target_id,
                    "location_id": row["location_id"],
                    "expires_on": row["expires_on"],
                    "variant": new_variant,
                    "self_id": row["id"],
                },
            )
            .mappings()
            .one_or_none()
        )
        if existing is None:
            db.execute(
                text("update lot_prices set food_id = :food_id, variant = :variant where id = :id"),
                {"food_id": target_id, "variant": new_variant, "id": row["id"]},
            )
            continue
        if existing["price_source"] != "receipt" and row["price_source"] == "receipt":
            db.execute(
                text("""
                    update lot_prices
                    set unit_price_cents = :cents, currency = :currency, price_source = 'receipt'
                    where id = :id
                """),
                {
                    "id": existing["id"],
                    "cents": row["unit_price_cents"],
                    "currency": row["currency"],
                },
            )
        db.execute(text("delete from lot_prices where id = :id"), {"id": row["id"]})

    # 3. Shopping entries (conflict-safe merge on natural key)
    shopping_rows = db.execute(
        text("""
            select id, household_id, food_id, variant, quantity, auto,
                   added_at, checked_at, checked_by, claimed_by
            from shopping_entries
            where food_id = any(:source_ids) and variant is not null
            order by household_id, added_at, id
        """),
        {"source_ids": source_ids},
    ).mappings()
    for row in shopping_rows:
        resolved = resolve_destination(row["household_id"], row["food_id"], row["variant"])
        if resolved is None:
            continue
        target_id, new_variant = resolved
        migrated_targets[(row["household_id"], row["food_id"])].add(target_id)
        existing = (
            db.execute(
                text("""
                select id, quantity, auto, checked_at, checked_by, claimed_by
                from shopping_entries
                where household_id = :household_id
                  and food_id = :food_id
                  and variant is not distinct from :variant
                  and id <> :self_id
                limit 1
            """),
                {
                    "household_id": row["household_id"],
                    "food_id": target_id,
                    "variant": new_variant,
                    "self_id": row["id"],
                },
            )
            .mappings()
            .one_or_none()
        )
        if existing is None:
            db.execute(
                text("""
                    update shopping_entries
                    set food_id = :food_id, variant = :variant
                    where id = :id
                """),
                {"food_id": target_id, "variant": new_variant, "id": row["id"]},
            )
            continue
        merged_food_ids.add(target_id)
        merged_entries.add((row["household_id"], str(target_id), new_variant))
        keep_checked = existing["checked_at"] is not None and row["checked_at"] is not None
        db.execute(
            text("""
                update shopping_entries
                set quantity = :quantity,
                    auto = :auto,
                    checked_at = :checked_at,
                    checked_by = :checked_by,
                    claimed_by = :claimed_by
                where id = :id
            """),
            {
                "id": existing["id"],
                "quantity": existing["quantity"] + row["quantity"],
                "auto": existing["auto"] and row["auto"],
                "checked_at": existing["checked_at"] if keep_checked else None,
                "checked_by": existing["checked_by"] if keep_checked else None,
                "claimed_by": (
                    None if keep_checked else (existing["claimed_by"] or row["claimed_by"])
                ),
            },
        )
        db.execute(text("delete from shopping_entries where id = :id"), {"id": row["id"]})

    # 4. Barcode aliases and receipt aliases
    for table, key_col in (("barcode_aliases", "barcode"), ("receipt_aliases", "text")):
        rows = db.execute(
            text(f"""
                select household_id, {key_col} as alias_key, food_id, variant
                from {table}
                where food_id = any(:source_ids) and variant is not null
                order by household_id, {key_col}
            """),
            {"source_ids": source_ids},
        ).mappings()
        for row in rows:
            resolved = resolve_destination(row["household_id"], row["food_id"], row["variant"])
            if resolved is None:
                continue
            target_id, new_variant = resolved
            migrated_targets[(row["household_id"], row["food_id"])].add(target_id)
            db.execute(
                text(f"""
                    update {table}
                    set food_id = :food_id, variant = :variant
                    where household_id = :household_id and {key_col} = :alias_key
                """),
                {
                    "food_id": target_id,
                    "variant": new_variant,
                    "household_id": row["household_id"],
                    "alias_key": row["alias_key"],
                },
            )

    # 5. Events (update food_id column and JSONB payload fields for history and undo)
    def rewrite_food_pair(household_id: UUID, obj: dict[str, Any]) -> bool:
        raw_food_id = obj.get("food_id")
        if not isinstance(raw_food_id, str):
            return False
        try:
            food_uuid = UUID(raw_food_id)
        except ValueError:
            return False
        resolved = resolve_destination(household_id, food_uuid, obj.get("variant"))
        if resolved is None:
            return False
        target_id, new_variant = resolved
        obj["food_id"] = str(target_id)
        if "variant" in obj:
            obj["variant"] = new_variant
        return True

    def rewrite_event_payload(household_id: UUID, payload: dict[str, Any]) -> bool:
        changed = False
        command = payload.get("command")
        if isinstance(command, dict):
            lot = command.get("lot")
            if isinstance(lot, dict):
                orig_food_id = lot.get("food_id")
                if rewrite_food_pair(household_id, lot):
                    changed = True
                if (
                    command.get("type") == "set_variant"
                    and isinstance(orig_food_id, str)
                    and isinstance(command.get("variant"), str)
                ):
                    try:
                        resolved_new = resolve_destination(
                            household_id, UUID(orig_food_id), command["variant"]
                        )
                    except ValueError:
                        resolved_new = None
                    if resolved_new is not None:
                        command["variant"] = resolved_new[1]
                        changed = True
                elif (
                    command.get("type") == "set_food"
                    and isinstance(command.get("food_id"), str)
                    and isinstance(lot.get("variant"), str)
                ):
                    try:
                        resolved_target = resolve_destination(
                            household_id, UUID(command["food_id"]), lot["variant"]
                        )
                    except ValueError:
                        resolved_target = None
                    if resolved_target is not None:
                        command["food_id"] = str(resolved_target[0])
                        changed = True
            else:
                orig_food_id = command.get("food_id")
                if (
                    command.get("type") == "shopping_set_variant"
                    and isinstance(orig_food_id, str)
                    and isinstance(command.get("new_variant"), str)
                ):
                    try:
                        resolved_new = resolve_destination(
                            household_id, UUID(orig_food_id), command["new_variant"]
                        )
                    except ValueError:
                        resolved_new = None
                    if resolved_new is not None:
                        command["new_variant"] = resolved_new[1]
                        changed = True
                if rewrite_food_pair(household_id, command):
                    changed = True
        for list_key in ("lots", "prices", "shopping", "links"):
            entries = payload.get(list_key)
            if not isinstance(entries, list):
                continue
            for pair in entries:
                if not isinstance(pair, list) or len(pair) != 2:
                    continue
                if isinstance(pair[0], dict) and rewrite_food_pair(household_id, pair[0]):
                    changed = True
                if isinstance(pair[1], dict) and rewrite_food_pair(household_id, pair[1]):
                    changed = True
                key = pair[0]
                if not isinstance(key, dict):
                    continue
                food = key.get("food_id")
                variant = key.get("variant")
                if (
                    list_key == "lots"
                    and (household_id, food, key.get("location_id"), key.get("expires_on"), variant)
                    in merged_lots
                ) or (list_key == "shopping" and (household_id, food, variant) in merged_entries):
                    payload["merged_snapshot"] = True
                    changed = True
        return changed

    event_rows = db.execute(
        text("""
            select household_id, id, food_id, payload
            from events
            where food_id = any(:event_ids) or kind = 'set_food'
            order by household_id, seq
        """),
        {"event_ids": [*source_ids, *merged_food_ids]},
    ).mappings()
    migrated_events = 0
    for row in event_rows:
        payload = json.loads(json.dumps(row["payload"])) if isinstance(row["payload"], dict) else {}
        command = payload.get("command") if isinstance(payload, dict) else None
        event_variant: str | None = None
        if isinstance(command, dict):
            lot = command.get("lot")
            raw_var = lot.get("variant") if isinstance(lot, dict) else command.get("variant")
            if isinstance(raw_var, str):
                event_variant = raw_var
        resolved_event = resolve_destination(row["household_id"], row["food_id"], event_variant)
        payload_changed = rewrite_event_payload(row["household_id"], payload)
        new_food_id = resolved_event[0] if resolved_event is not None else row["food_id"]
        if new_food_id != row["food_id"] or payload_changed:
            db.execute(
                text("""
                    update events
                    set food_id = :food_id, payload = cast(:payload as jsonb)
                    where household_id = :household_id and id = :id
                """),
                {
                    "household_id": row["household_id"],
                    "id": row["id"],
                    "food_id": new_food_id,
                    "payload": json.dumps(payload),
                },
            )
            migrated_events += 1

    # 6. Habits & price habits: move when all household references on a retired umbrella
    # collapsed cleanly to a single target food and no rows remain on the umbrella.
    for (household_id, source_id), targets in sorted(migrated_targets.items()):
        if source_id not in retired_ids or len(targets) != 1:
            continue
        remaining = db.scalar(
            text("""
                select (
                    exists(select 1 from lots where household_id = :h and food_id = :s)
                    or exists(select 1 from lot_prices where household_id = :h and food_id = :s)
                    or exists(
                        select 1 from shopping_entries where household_id = :h and food_id = :s
                    )
                    or exists(
                        select 1 from recipe_ingredients where household_id = :h and food_id = :s
                    )
                    or exists(
                        select 1 from barcode_aliases where household_id = :h and food_id = :s
                    )
                    or exists(
                        select 1 from receipt_aliases where household_id = :h and food_id = :s
                    )
                )
            """),
            {"h": household_id, "s": source_id},
        )
        if remaining:
            continue
        target_id = next(iter(targets))
        ids = {"household": household_id, "source": source_id, "target": target_id}
        db.execute(
            text("""
                update food_habits h
                set add_count = h.add_count + s.add_count,
                    last_added_at = greatest(h.last_added_at, s.last_added_at),
                    min_quantity = greatest(h.min_quantity, s.min_quantity),
                    pack_size = coalesce(h.pack_size, s.pack_size),
                    default_location_id = coalesce(h.default_location_id, s.default_location_id),
                    recent_shelf_lives = case
                        when h.last_added_at > s.last_added_at
                        then s.recent_shelf_lives || h.recent_shelf_lives
                        else h.recent_shelf_lives || s.recent_shelf_lives
                    end
                from food_habits s
                where s.household_id = :household and s.food_id = :source
                  and h.household_id = :household and h.food_id = :target
            """),
            ids,
        )
        db.execute(
            text("""
                delete from food_habits s
                using food_habits h
                where s.household_id = :household and s.food_id = :source
                  and h.household_id = :household and h.food_id = :target
            """),
            ids,
        )
        db.execute(
            text("""
                update food_habits
                set food_id = :target
                where household_id = :household and food_id = :source
            """),
            ids,
        )

        # Price habits
        source_prices = db.scalar(
            text("""
                select recent_unit_prices_cents from food_price_habits
                where household_id = :household and food_id = :source
            """),
            ids,
        )
        if source_prices is not None:
            target_prices = db.scalar(
                text("""
                    select recent_unit_prices_cents from food_price_habits
                    where household_id = :household and food_id = :target
                """),
                ids,
            )
            if target_prices is None:
                db.execute(
                    text("""
                        update food_price_habits
                        set food_id = :target
                        where household_id = :household and food_id = :source
                    """),
                    ids,
                )
            else:
                merged_prices = [*source_prices, *target_prices][-10:]
                db.execute(
                    text("""
                        update food_price_habits
                        set recent_unit_prices_cents = cast(:prices as jsonb)
                        where household_id = :household and food_id = :target
                    """),
                    {**ids, "prices": json.dumps(merged_prices)},
                )
                db.execute(
                    text("""
                        delete from food_price_habits
                        where household_id = :household and food_id = :source
                    """),
                    ids,
                )

    logging.getLogger("alembic.runtime.migration").info(
        "Degeneralized %d household-umbrella pairs and updated %d events",
        len(migrated_targets),
        migrated_events,
    )


def downgrade() -> None:
    """Split food identities and household custom foods remain valid on the older schema."""
