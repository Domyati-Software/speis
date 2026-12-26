"""Austrian food words, and words that name a line, a filling or a shelf."""

import pytest

from speis.foods.catalog import built_in_food_id
from speis.foods.product_names import (
    ProductMatch,
    barcode_prediction,
    receipt_match,
)


@pytest.mark.parametrize(
    ("brand", "product", "food", "kind"),
    [
        # TANN's counter labels are curated; a cut its labels do not name still reads as itself.
        ("Tann", "Bauchspeck geschnitten", "bacon", "curated"),
        ("Tann", "Leberkäse", "leberkaese", "curated"),
        ("Hofstädter", "Schinkenspeck geschnitten", "bacon", "multi_food"),
        ("maxi.Fleisch", "Schweineschnitzel geschnitten", "pork", "multi_food"),
    ],
)
def test_austrian_meat_labels_name_the_cut(brand: str, product: str, food: str, kind: str) -> None:
    title = f"{brand} {product}"
    assert barcode_prediction(title, product, brand).kind == kind
    assert receipt_match(title) == ProductMatch(built_in_food_id(food))


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Oven and grill cheeses are cheeses, not a liqueur's herbs.
        ("ZQX Ofenkäse Kräuter", "camembert"),
        ("ZQX Back-Camembert", "camembert"),
        ("ZQX Grillkäse", "halloumi"),
        ("ZQX Kräuterlikör", "liqueur"),
        # Named cheeses, and a cheese the catalog has no name for.
        ("ZQX Maasdamer", "semi_hard_cheese"),
        ("ZQX Appenzeller", "semi_hard_cheese"),
        ("ZQX Bierkäse", "semi_hard_cheese"),
        ("ZQX Bergkäse", "semi_hard_cheese"),
        ("ZQX Käse Leberkäse", "leberkaese"),
        ("ZQX Baguette Käse", "baguette"),
        ("ZQX Schafkäse", "feta"),
        ("ZQX Ziegenrolle", "goat_cheese"),
        # Herbs, garlic or egg season a cheese; a grated cheese names its kind.
        ("ZQX Streichkäse Bärlauch", "cream_cheese"),
        ("ZQX Ei Streichkäse", "cream_cheese"),
        ("ZQX Emmentaler Reibkäse", "grated_cheese"),
        ("ZQX Pfefferoni mit Frischkäse", "chili"),
        # Whole or dried keeps a spice, but names none beside a bird or a fruit.
        ("ZQX Pfeffer ganz", "black_pepper"),
        ("ZQX Oregano getrocknet", "oregano"),
        ("ZQX Zimt ganz", "cinnamon"),
        ("ZQX Ente ganz", "fresh_meat"),
        ("ZQX ganze Hähnchen", "chicken_breast"),
        ("ZQX Mango getrocknet", "dried_mango"),
        ("ZQX Marillen getrocknet", "dried_apricots"),
        ("ZQX Trockenpflaumen", "prunes"),
        ("ZQX Himbeeren gefriergetrocknet", None),
        ("ZQX Gewürzmischung Knoblauch und Shrimp", "seasoning_mix"),
        ("ZQX Dorade mit Grillgewürz", None),
        # A hyphenated compound names its last part, unless that part is a cut.
        ("ZQX Semmel-Wecken", "bread"),
        ("ZQX Brioche-Kipferl", "croissants"),
        ("ZQX Kamillen-Tee", "chamomile_tea"),
        ("ZQX Ribeye-Steak", "entrecote"),
        ("ZQX Maishendl-Filetschnitzel", "chicken_breast"),
        ("ZQX Schweinsminutensteak vom Karree", "pork"),
        # A qualifier that spells a second phrase does not cancel the product.
        ("ZQX Protein Joghurt natur", "protein_yogurt"),
        ("ZQX Joghurt natur", "yogurt"),
        ("ZQX Weisse Bohnen BBQ Sauce", None),
        # Poultry: the bird, and smoked or grilled breast as a cold cut.
        ("ZQX Hähnchen Schnitzel", "chicken_breast"),
        ("ZQX Putenbrust", "turkey_breast"),
        ("ZQX Puten Schwarzwälder", "turkey_slices"),
        ("ZQX Hühnerbrust gegrillt", "chicken_slices"),
        ("ZQX Putenbrust Aufschnitt", "turkey_slices"),
        ("ZQX Putenschinken", "ham"),
        ("ZQX Entenbrust", "fresh_meat"),
        # A strudel is a cake when fruit, curd or nuts fill it, and its filling otherwise.
        ("ZQX Strudel di Mele", "cake"),
        ("ZQX Erdbeerstrudel", "cake"),
        ("ZQX Topfen Heidelbeerstrudel", "cake"),
        ("ZQX Butter Apfelstrudel", "cake"),
        ("ZQX Spinatstrudel", "spinach"),
        ("ZQX gezogener Strudel", None),
        ("ZQX Strudelteig gezogen", "strudel_dough"),
        ("ZQX Strudeltopfen", "quark"),
        ("ZQX Topfencreme Cheesecake", "quark"),
        ("ZQX Joghurt Karamell Cheesecake", "yogurt"),
        ("ZQX Cheesecake mit Topfen", "cake"),
        ("ZQX Joghurt Rührkuchen", "cake"),
        # Wiener before another food is where it is from.
        ("ZQX Wiener Grieß", "semolina"),
        ("ZQX Wiener Würstel", "sausages"),
        ("ZQX Wiener", "sausages"),
        ("ZQX Protein-Milchshake Vanille", "protein_drink"),
        ("ZQX Joghurt Lebkuchen Edition", "yogurt"),
        # A hyphen joins a compound only when it reads as the food after it.
        ("ZQX Vanille & Erdbeer - Eis", "ice_cream"),
        ("ZQX Matcha Kokos-Hafer-Grüntee", "green_tea"),
        ("ZQX Zuppa ai frutti di mare", "soup"),
        ("ZQX Protein Mandel Creme", "nut_butter"),
        # An Austrian Wecken is a loaf, and a variety without a food keeps the label's food.
        ("ZQX Kornwecken Weizenmischbrot, geschnitten", "bread"),
        # A spread is the product, whatever it is made of.
        ("ZQX Aufstrich Kürbiskern", "veggie_spread"),
        ("ZQX Thunfisch-Aufstrich", "veggie_spread"),
        ("ZQX Himbeer Aufstrich", "jam"),
        ("ZQX Aufstrich Nuss Nougat", "chocolate_spread"),
        ("ZQX Brötchen mit Thunfischaufstrich", "filled_roll"),
        ("ZQX Erdäpfelkas", "veggie_spread"),
        # A base or fix for a dish is a sauce mix; a base of a breakfast or cream is not.
        ("ZQX Basis für Rahmschnitzel", "sauce_mix"),
        ("ZQX Fix für Gulasch", "sauce_mix"),
        ("ZQX Porridge Basis", "oats"),
        ("ZQX Basis Granola", "muesli"),
        ("ZQX Sahne-Basis", "cream"),
        ("ZQX Polenta Fix", "polenta"),
        ("ZQX Gelier Fix mit Agar", "gelatin"),
        ("ZQX Basis für Topfenteig", "baking_mix"),
        # Grains.
        ("ZQX Weizengrieß", "semolina"),
        ("ZQX Polenta", "polenta"),
        ("ZQX Grießpudding", "semolina_pudding"),
        ("ZQX Goldhirse", "millet"),
        ("ZQX Bulgur", "bulgur"),
        ("ZQX Quinoa", "quinoa"),
        # Other gaps.
        ("ZQX Thunfischsalat Mexiko", "tuna_can"),
        ("ZQX Mürbgebäck", "biscuits"),
        ("ZQX Maiswaffeln", "rice_cakes"),
        ("ZQX Shiitake", "mushrooms"),
        ("ZQX Pizzakombi", "pizza_dough"),
        ("ZQX Instant Nudel Huhn", "instant_noodles"),
        # A label names its product before the comma and the variety after it.
        ("ZQX Gemüse, Borettane Zwiebeln", "onions"),
        ("ZQX Spezial, Schwein", "pork"),
        ("ZQX Rollen, Rind", "beef"),
        ("ZQX Bratwürstel, Rind", "bratwurst"),
        # A bar's words say which bar it is.
        ("ZQX Riegel Erdnuss Cranberry", "cereal_bars"),
        ("ZQX Protein Riegel", "protein_bar"),
        ("ZQX Karamell Riegel", "chocolate_bar"),
        # A bare cheese word names the product only when it leads or a style follows.
        ("ZQX Käse aus ZQX", "semi_hard_cheese"),
        ("ZQX Käse nach ZQX Art", "semi_hard_cheese"),
        ("ZQX Käsefondue", "semi_hard_cheese"),
        ("ZQX Chips Käse", "crisps"),
        ("ZQX Burek mit Käse", None),
        # A flavour phrase yields to another word's product.
        ("ZQX Rote Zwiebel", "onions"),
        ("ZQX Pudding Rote Zwiebel", "pudding"),
        ("ZQX Kaugummi Minze", "chewing_gum"),
        # Only a sliced or smoked breast is a cold cut; a grilled half bird is not.
        ("ZQX Hendlbrust gegrillt", "chicken_slices"),
        ("ZQX 1/2 Hendl gegrillt", "chicken_breast"),
        ("ZQX Hähnchenschnitzel geschnitten", "chicken_breast"),
        ("ZQX Hühner Nuggets", "chicken_nuggets"),
        ("ZQX Vegane Nuggets", "veggie_schnitzel"),
        # A sauce beats what flavours it, a named sauce the generic one, and a product before
        # a join the sauce it comes with.
        ("ZQX Knoblauch Sauce", "sauce"),
        ("ZQX Pepper Sauce", "hot_sauce"),
        ("ZQX Estragon Senf", "mustard"),
        ("ZQX Sauce Tartare", "remoulade"),
        ("ZQX Sugo Basilikum", "pasta_sauce"),
        ("ZQX Pizzasauce mit Oregano", "pasta_sauce"),
        ("ZQX Sweet Chili Salami", "salami"),
        ("ZQX Garnelen mit Chili Sauce", "shrimp"),
        ("ZQX Grieß Pudding Kirschsoße", "semolina_pudding"),
        ("ZQX Dill-Senf-Sauce mit Honig", "sauce"),
        # Meatballs are a ready meal, Paradeissauce a tomato sauce and no ice-cream sauce,
        # and fresh chicken meatballs at the counter are chicken.
        ("ZQX Fleischbällchen in Paradeissauce mit Penne", "ready_meal"),
        ("ZQX Paradeissauce Basilikum", "pasta_sauce"),
        ("ZQX Eissauce Schoko", "dessert_sauce"),
        ("ZQX Hendl Fleischbällchen frisch", "chicken_breast"),
        ("ZQX Tuna Sandwich", "sandwich"),
        ("ZQX Hot Dog", "sausages"),
        ("ZQX Hot Dog Brötchen", "rolls"),
        ("ZQX Mango Chutney", "sauce"),
        ("ZQX Waffeln Mais-Quinoa", "rice_cakes"),
        ("ZQX Waffeln Haselnuss", "waffles"),
        ("ZQX Chips Sour Cream", "crisps"),
        ("ZQX Cracker Sour Cream & Onion", "crackers"),
        ("ZQX Sauce Sour Cream", "sauce"),
        ("ZQX Sour Cream", "sour_cream"),
        ("ZQX BBQ Sauce rauchige BBQ Sauce", "bbq_sauce"),
        ("ZQX Pralinen Klassik", "chocolate"),
        ("ZQX Nuggets", None),
        ("ZQX vegane Nuggets", "veggie_schnitzel"),
        # A salad is named by what is in it.
        ("ZQX Heringssalat Klassisch", "deli_salad"),
        ("ZQX Wurstsalat Schweizer Art", "deli_salad"),
        ("ZQX Nudel-Salat", "deli_salad"),
        ("ZQX Paprikasalat", "pickles"),
        ("ZQX Fisolensalat", "pickles"),
        ("ZQX Jungsalat Mix", "mixed_salad"),
        ("ZQX Rucola-Salat", "rocket"),
        ("ZQX Erdäpfelsalat", "potato_salad"),
        ("ZQX Heringssalat Hering mit Sahne", "deli_salad"),
        ("ZQX Thunfischsalat", "tuna_can"),
        ("ZQX Eisbergsalat", "iceberg_lettuce"),
        ("ZQX Salatgurke", "cucumber"),
        ("Pflügelmeier ZQX Erdäpfelsalat", "potato_salad"),
        ("ZQX Müsli Schokolade", "muesli"),
        ("ZQX Schokolade Cornflakes", "chocolate"),
        ("ZQX Joghurt Kaffee", "yogurt"),
        ("ZQX Bauernlaib", "bread"),
        ("ZQX Roggen- laib 750g", "bread"),
        ("ZQX Gemüselaibchen", "veggie_burger"),
        ("ZQX Baguette Brötchen Schinken", "filled_roll"),
        ("ZQX Schinken Baguette", "filled_roll"),
        ("ZQX Baguette Gouda überbacken", "baguette"),
        ("ZQX Baguettes 2 x 150g", "baguette"),
        ("ZQX Knoblauchbaguette", "baguette"),
        ("ZQX Weckerl Kürbiskern", "rolls"),
        ("ZQX Marzipan Schwein", "marzipan"),
        ("ZQX Marzipan-kartoffel 110g", "marzipan"),
        ("ZQX Marzipan Stollen", "cake"),
        ("ZQX Schokolade Marzipan", "chocolate"),
        ("ZQX Tafel Zartbitter", "chocolate"),
        ("ZQX Tafelspitz", "beef"),
        ("ZQX Nuss-Nougat Palatschinken", "pancakes"),
        ("ZQX Palatschinkenmehl", "flour"),
        ("ZQX Tortelloni Ricotta & Spinat", "tortellini"),
        ("ZQX Tortelloni Prosciutto", "tortellini"),
        ("ZQX Ravioli Grüner Spargel und Rohschinken", "ravioli"),
        ("ZQX Ravioli Pesto Rosso", "ravioli"),
        ("ZQX Pesto Rosso", "pesto"),
        ("ZQX Gnocchi Pesto Rosso", "pesto"),
        ("ZQX Spiralen", "pasta"),
        ("ZQX Pfandlkraut", "sauerkraut"),
        ("ZQX Tafelöl", None),
        ("ZQX Landbrot - Mehl aus Österreich", "bread"),
        ("ZQX Weizenmehl aus Österreich", "flour"),
        ("ZQX Karpfen in Rapsöl mit Thymian", "fish_fillet"),
        ("ZQX Quorx in Rapsöl mit Thymian", None),
        ("ZQX Belugalinse mit Balsamico Aufstrich", "veggie_spread"),
        ("ZQX Seesaibling in Rapsöl mit Basilikum", "trout"),
        ("ZQX Schollenfilet paniert", "fish_fillet"),
        ("ZQX Wasabi Paste für Sushi", "horseradish"),
        ("ZQX Wasabi Erdnüsse", "peanuts"),
        ("ZQX Erdnüsse Wasabi", "peanuts"),
        ("ZQX Oberwasser Saiblingsfilet", "trout"),
        ("ZQX Mineralwasser", "water"),
        ("ZQX Welsfilet ohne Haut", "fish_fillet"),
        ("ZQX Anchovis mit Kapern in Olivenöl", "anchovies"),
        ("ZQX Sardellenringe in Sonnenblumenöl", "anchovies"),
        ("ZQX Kapern in Essig", "capers"),
        ("ZQX Kalbsleberpastete", "liver_sausage"),
        ("ZQX Pußta Salat", "pickles"),
        ("ZQX Bohnen Salat", "pickles"),
        ("ZQX Ei Salat", "deli_salad"),
        ("ZQX Batavia Salat", "mixed_salad"),
        ("ZQX Griechischer Salat", None),
        ("ZQX Radicchio", "radicchio"),
        ("ZQX Chicorée rot", "chicory"),
        ("ZQX Endiviensalat", "endive"),
        ("ZQX Salat Gentilina", "butterhead_lettuce"),
        ("ZQX Salat-Mischung Chicorée, Radicchio", "mixed_salad"),
        ("ZQX Goji Beere Riegel", "cereal_bars"),
        ("ZQX Gewürzöl, Knoblauch", None),
        ("ZQX Gurki Räder", "pickles"),
        ("ZQX Grand Dessert Vanille", "pudding"),
        ("ZQX Joghurt Vanille Dessert", "yogurt"),
        ("ZQX Apfelstrudel Dessert", "cake"),
        ("ZQX Joghurtdessert Mango", "yogurt"),
        ("ZQX Pizza Margherita doppia Mozzarella", "frozen_pizza"),
        ("ZQX Margherita", "frozen_pizza"),
        ("ZQX Pizza Mozzarella", None),
        ("ZQX Haselnuss-Nougat-Creme", "chocolate_spread"),
        ("ZQX Croissants gefüllt mit Nuss-Nougat-Creme", "croissants"),
        ("ZQX Frischkäsecreme Gemüse", "cream_cheese"),
        ("ZQX Kochcreme 15% Fett", "cream"),
        ("ZQX Pork Cheeseburger", "ready_meal"),
        ("ZQX Antipasti Pfefferoni gefüllt mit Frischkäse", "mixed_antipasti"),
        ("ZQX Ravioli gefüllt mit Ricotta", "ravioli"),
        ("ZQX Frischkäse gefüllt", "cream_cheese"),
        ("ZQX Lasagne Bolognese", "lasagna"),
        ("ZQX Ciabatta 4er", "baguette"),
        ("ZQX Grissini Torinesi", "pretzel_sticks"),
        ("ZQX Cashew Gesalzen", "cashews"),
        ("ZQX Trinkmahlzeit Choco", "protein_drink"),
        ("ZQX Adventkalender", "chocolate"),
        ("ZQX Muffin Marmor", "cake"),
        ("ZQX Macadamias geröstet", "macadamia_nuts"),
        ("ZQX Nusskernmischung", "trail_mix"),
        ("ZQX Champignons in Öl", "canned_mushrooms"),
        ("ZQX Kaninchen Pastete", "veggie_spread"),
        ("ZQX Smoothie-Chips Multifrucht", None),
        ("ZQX Speiseöl", "frying_oil"),
        ("ZQX Kardinalschnitte", "cake"),
        ("ZQX Meeresfrüchtesalat", "deli_salad"),
        ("ZQX Meeres- fruechtsalat 1kg", "deli_salad"),
        ("ZQX veganes Schnitzel", "veggie_schnitzel"),
        ("ZQX Pfandl-Kraut zu Bratl & Knödel", None),
        ("ZQX Topfen Kaffee", "quark"),
        ("ZQX Milch Kaffee", "coffee"),
        ("ZQX Kaffee Sahne", "coffee"),
        ("ZQX Hühnersuppe 6 Würfel", "stock_cubes"),
        ("ZQX Hühnersuppe", "soup"),
        ("ZQX Klare Suppe", "stock_cubes"),
        ("ZQX Erdäpfelgulasch", "canned_stew"),
        ("ZQX Tomaten stückig mit Basilikum", "canned_tomatoes"),
        ("ZQX Kartoffel-Mayo-Salat", "potato_salad"),
        ("ZQX Kartoffel Mayo", "mayonnaise"),
        ("ZQX Heringsfilets in Tomatensauce", "canned_herring"),
        # Sweets.
        ("ZQX Milchschnitte", "milk_snack"),
        ("ZQX Kuvertüre Zartbitter", "chocolate"),
        ("ZQX Mozartkugeln", "chocolate"),
        ("ZQX Eissalat", "iceberg_lettuce"),
        ("ZQX Dominosteine", "chocolate"),
        ("ZQX Schokobananen", "chocolate"),
        ("ZQX Weinkäse", "camembert"),
        ("ZQX Tête de Moine AOP", "semi_hard_cheese"),
        ("ZQX Suppenwürfel Rind", "stock_cubes"),
        ("ZQX Bauernschnitten", "crispbread"),
        ("ZQX Chili-Gewürzöl", None),
        ("ZQX Hartwurst-Aufschnitt", "salami"),
        # A base names its dish after the comma, and a grilled breast is a cold cut.
        ("ZQX Basis, Gulasch", "sauce_mix"),
        ("ZQX Geflügelbrust gegrillt, Huhn", "chicken_slices"),
        ("ZQX Geflügelbrust gegrillt, Pute", "turkey_slices"),
        ("ZQX Leichte Steaks, Schwein", "pork"),
        # A flavour before the comma names the product before what it is pickled in, but
        # starts a list of flavours.
        ("ZQX Borettane Zwiebeln, Aceto Balsamico", "onions"),
        ("ZQX Fruchtmus Apfel, Birne", "applesauce"),
        # A named cheese beats its sliced form.
        ("ZQX Käsescheiben, Emmentaler", "emmental"),
        ("ZQX Gouda Käsescheiben", "gouda"),
        ("ZQX Käsescheiben", "cheese_sliced"),
        # Mushrooms in oil are preserved.
        ("ZQX Champignons geschnitten in Öl", "canned_mushrooms"),
        ("ZQX Champignons", "mushrooms"),
        # Chips are the product, whatever seasons them, unless they are of fruit or chocolate.
        ("ZQX Chips Ketchup", "crisps"),
        ("ZQX Krabben Chips", "crisps"),
        ("ZQX Linsenchips Meersalz", "crisps"),
        ("ZQX Chips Sour Cream & Onion-Geschmack", "crisps"),
        ("ZQX Chips Cracker mit Meersalz", "crackers"),
        ("ZQX Apfelchips", "apple_chips"),
        ("ZQX Erdbeer Chips", "dried_strawberries"),
        ("ZQX Himbeerchips", None),
        ("ZQX Choco Chips", "chocolate"),
        ("ZQX Nacho Chips", "tortilla_chips"),
        ("ZQX Ketchup", "ketchup"),
        # A phrase is the product before its own flavour.
        ("ZQX Instant Noodles Huhn Geschmack", "instant_noodles"),
        ("ZQX Saucy Noodles Teriyaki Geschmack", "instant_noodles"),
        ("ZQX Popcorn Butter Geschmack", "popcorn"),
        # Pickled vegetables, sardines, compote, oat drinks and beans.
        ("ZQX Salzgurken", "pickles"),
        ("ZQX Silberzwiebeln", "pickles"),
        ("ZQX Gurken", "cucumber"),
        ("ZQX Sardinen in Olivenöl", "canned_sardines"),
        ("ZQX Marillenröster", "compote"),
        ("ZQX Kirschen-Kompott", "compote"),
        ("ZQX Hafer Drink", "oat_milk"),
        ("ZQX Haferflocken", "oats"),
        ("ZQX Kidney Bohnen", "kidney_beans"),
        ("ZQX Cannellini Bohnen", "white_beans"),
        ("ZQX Grüne Bohnen", "green_beans"),
        # Pasta by its generic name, and a plaited loaf is cake.
        ("ZQX Eierteigwaren Spiralen", "pasta"),
        ("ZQX Teigwaren Spaghetti", "spaghetti"),
        ("ZQX Teigwaren Hörnchen", "pasta"),
        ("ZQX Butterzopf", "cake"),
        ("ZQX Brioche-Zopf", "cake"),
        ("ZQX Brioche", "bread"),
        ("ZQX Extra Soft Sandwich", "toast"),
        ("ZQX Sandwich mit Schinken", "sandwich"),
        # A vegan meat is its plant analogue.
        ("ZQX veganes Faschiertes", "veggie_mince"),
        ("ZQX vegane Wiener Würstchen", "veggie_sausage"),
        ("ZQX veganer Schinken", "veggie_slices"),
        ("ZQX vegane Schnitzel", "veggie_schnitzel"),
        ("ZQX Soja Geschnetzeltes", "veggie_pieces"),
        ("ZQX Hühner-Geschnetzeltes frisch", "chicken_breast"),
        ("ZQX Schweinsgeschnetzeltes", "pork"),
        ("ZQX Putengeschnetzeltes", "turkey_breast"),
        ("ZQX Tempeh natur", "tempeh"),
        ("ZQX vegane Falafel", "falafel"),
        ("ZQX Tempeh Sojabohne Teriyaki", "tempeh"),
        ("ZQX Tempeh Kichererbsen", "tempeh"),
        ("ZQX Spaghetti rote Linsen", "spaghetti"),
        ("ZQX Penne Kichererbsen", "pasta"),
        ("ZQX Edamame Spaghetti", "spaghetti"),
        ("ZQX Edamame", "edamame"),
        ("ZQX Rote Linsen", "lentils"),
        ("ZQX Faschiertes", "minced_meat"),
        ("ZQX vegane Butter", "butter"),
        # Vinegar, and what is preserved in it.
        ("ZQX Tafelessig", "spirit_vinegar"),
        ("ZQX Hesperiden Essig", "spirit_vinegar"),
        ("ZQX Kräuteressig", "herb_vinegar"),
        ("ZQX Himbeeressig", "raspberry_vinegar"),
        ("ZQX Weinessig", "white_wine_vinegar"),
        ("ZQX Mostessig", "apple_cider_vinegar"),
        ("ZQX Gurken in Essig", "pickles"),
        ("ZQX Champignons in Essig", "canned_mushrooms"),
        ("ZQX Hering in Essig", "herring"),
        # A dressing or sugo beats the oil and herbs that flavour it, and liquid is no vinegar.
        ("ZQX Salat-Dressing Essig-Öl", "salad_dressing"),
        ("ZQX Tomatensugo mit Basilikum und Olivenöl", "pasta_sauce"),
        ("ZQX Süßstoff flüssig", "sweetener"),
        ("ZQX Essig", None),
        ("ZQX Tomaten-Essig", None),
        ("ZQX Bier-Essig", None),
        ("ZQX Walnussessig mit Apfelnote", None),
        ("ZQX Salat-Dressing Essig-Öl", "salad_dressing"),
        ("ZQX Leinöl", "linseed_oil"),
        # Bubble gum flavours another product.
        ("ZQX Pudding Bubble Gum", "pudding"),
        ("ZQX Bubble Gum Pfefferminzlikör", "liqueur"),
        ("ZQX Bubble Gum", "chewing_gum"),
        ("ZQX Kuvertüre Vollmilch", "chocolate"),
        ("ZQX Vollmilch", "milk"),
        ("ZQX Pizza Salami", "frozen_pizza"),
        ("ZQX Pizza Thunfisch", "frozen_pizza"),
        ("ZQX Heringsfilet in Tomaten Creme", "herring"),
        ("ZQX Heringsfilet in Dill-Sahnesauce", "herring"),
        ("ZQX Dill-Sahnesauce", "sauce"),
        ("ZQX Kartoffelsalat Essig/Öl", "potato_salad"),
        ("ZQX Olivenöl mit Knoblauch", "olive_oil"),
        ("ZQX Thymian Gewürzöl", None),
        ("ZQX Barista Mandel Drink", "almond_milk"),
        ("ZQX Salami", "salami"),
        ("ZQX Pizza Mozzarella", None),
        ("ZQX Pizza & Baguette Käse Toast", None),
        ("ZQX Bananenschnitte", "cake"),
        ("ZQX Condimento Bianco", "balsamic_vinegar"),
        ("ZQX Bianco", None),
        ("ZQX Vanille Geschmack", None),
        # The milk a product is made from is no product.
        ("ZQX Gold aus Wiesenmilch", None),
        ("ZQX Almkäse aus Wiesenmilch", "semi_hard_cheese"),
        ("ZQX Joghurt aus Schafmilch", "yogurt"),
        ("ZQX Milch aus Österreich", "milk"),
    ],
)
def test_austrian_food_words(name: str, expected: str | None) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == (built_in_food_id(expected) if expected else None)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A baby brand's snack, porridge and jar, and a drink that stays a drink.
        ("Hipp ZQX Zebra Riegel Apfel", "baby_snack"),
        ("Hipp ZQX Reiswaffeln Birne", "baby_snack"),
        ("Holle ZQX Babykeks Dinkel", "baby_snack"),
        ("Hipp ZQX Gute Nacht Griessbrei", "baby_porridge"),
        ("Hipp ZQX Frucht & Getreide Apfel mit Babykeks", "baby_porridge"),
        ("Holle ZQX Gläschen Karotten", "baby_jar"),
        ("Hipp ZQX Reis mit Karotten & Pute", "baby_jar"),
        ("Hipp ZQX Gemüserisotto", "baby_jar"),
        ("Holle ZQX Still-Tee", "herbal_tea"),
        ("Hipp ZQX Mineralwasser", "water"),
        # A bakery's last word says what it baked; outside a bakery the word says nothing.
        ("ZQX Backstube Zqxschnitte", "cake"),
        ("ZQX Backstube Zqxkranz", "cake"),
        ("ZQX Backstube Langer Roggen", "bread"),
        ("ZQX Backstube Zqxpaerle", "rolls"),
        ("ZQX Backstube Zqx Burger", "burger_buns"),
        ("ZQX Backstube Zimtsternteig", "cookie_dough"),
        # An animal and a cut of it are its meat; a breed names the animal.
        ("ZQX Almrind Gusto", "beef"),
        ("ZQX Alpenochs Schnitzel", "beef"),
        ("ZQX Duroc Zqxsteak", "pork"),
        ("ZQX Schweinsbauchfleischstreifen", "pork"),
        # A sweets brand's line that names another food is that food.
        ("Bounty ZQX Ice Cream", "ice_cream"),
        ("Suchard Express ZQX", "cocoa"),
        ("Suchard ZQX Schokolade 70% Kakao", "chocolate"),
        ("Nestlé ZQX Cerealien", "muesli"),
        ("Mikado ZQX Milchschokolade", "biscuits"),
        ("Berger ZQX Hausbrot", "bread"),
        ("Rauch ZQX Blütenhonig", "honey"),
        ("Kotányi Zqxwein-Fix", "seasoning_mix"),
        # A multi-food maker's rest that is one prepared food's whole name is that food.
        ("Fischer Lebkuchenteig", "cookie_dough"),
        # A dried fruit and a fruit's chips are the dried food.
        ("ZQX Mango getrocknet", "dried_mango"),
        ("ZQX Apfelchips", "apple_chips"),
        ("ZQX Bananenchips", "banana_chips"),
    ],
)
def test_a_line_word_names_the_food(name: str, expected: str) -> None:
    match = receipt_match(name)
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # The neighbours keep their food: no bakery, no cut, a particle is no modifier, and a
        # new fruit or dough flavours what it is in.
        ("ZQX Almrind Joghurt", "yogurt"),
        ("ZQX Rosé IGP Terre du Midi", "rose_wine"),
        ("ZQX Joghurt Himbeer-Granatapfel", "yogurt"),
        ("ZQX Proteinriegel Cookie Dough", "protein_bar"),
        ("ZQX Eis Cookie Dough", "ice_cream"),
        ("ZQX Granatapfel", "pomegranate"),
        ("ZQX Paprika edelsüß", "paprika_powder"),
        ("ZQX Paprika rot", "bell_pepper"),
        ("ZQX Focaccia Olivenöl & Meersalz", "rolls"),
        ("ZQX Focaccia Prosciutto", "filled_roll"),
        ("ZQX Knäckebrot Meersalz", "crispbread"),
        ("ZQX Gurken Sticks", "pickles"),
        ("ZQX Kürbiskerne", "pumpkin_seeds"),
    ],
)
def test_a_line_word_leaves_its_neighbours(name: str, expected: str) -> None:
    match = receipt_match(name)
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    "name",
    ["ZQX Zqxkranz", "ZQX Backstube", "Hipp ZQX", "ZQX Nougat", "ZQX Erbsen"],
)
def test_a_line_word_without_a_food_stays_blank(name: str) -> None:
    match = receipt_match(name)
    assert match is None or match.preferred is None


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # Vegetables, herbs, fruit and seafood the catalog lacked.
        ("ZQX Fenchel", "fennel"),
        ("ZQX Fencheltee", "herbal_tea"),
        ("ZQX Pastinaken", "parsnips"),
        ("ZQX Topinambur", "jerusalem_artichoke"),
        ("ZQX Mangold", "chard"),
        ("ZQX Pak Choi", "pak_choi"),
        ("ZQX Gartenkresse", "cress"),
        ("ZQX Lemongrass", "lemongrass"),
        ("ZQX Sprossen", "sprouts"),
        ("ZQX Speisetrüffel", "truffles"),
        ("ZQX Bambussprossen", "bamboo_shoots"),
        ("ZQX Pomelo", "grapefruit"),
        ("ZQX Radler Grapefruit", "radler"),
        ("ZQX Calamari paniert", "squid"),
        ("ZQX Surimi Sticks", "surimi"),
        ("ZQX Kartoffelpüree", "mashed_potatoes"),
        # Austrian and shop words for foods the catalog has.
        ("ZQX Kohl", "white_cabbage"),
        ("ZQX Kohlrabi", "kohlrabi"),
        ("ZQX Gelbe Rüben", "carrots"),
        ("ZQX Garnelenspieße Knoblauch", "shrimp"),
        ("ZQX Vanilleeis", "ice_cream"),
        ("ZQX Mango Sorbet", "ice_cream"),
        ("ZQX Gulaschfleisch vom Jungstier", "beef"),
        ("ZQX Rindsbackerl", "beef"),
        ("ZQX Lamm-Schlögel", "lamb"),
        ("ZQX Salame Milano", "salami"),
        ("ZQX Salsiccia", "bratwurst"),
        ("ZQX Coppa di Parma", "cured_ham"),
        ("ZQX Pariserkranzl", "lyoner"),
        ("ZQX Edeltruthahnbrust gegrillt", "turkey_slices"),
        ("ZQX Gänseleberparfait", "liver_sausage"),
        ("ZQX Teufelroller", "herring"),
        ("ZQX Birnenhälften", "compote"),
        ("ZQX Fruchtcocktail", "compote"),
        ("ZQX Gemüse Allerlei", "frozen_vegetables"),
        ("ZQX Staubzucker", "powdered_sugar"),
        ("ZQX Zuckersticks", "sugar"),
        ("ZQX Kokosette", "desiccated_coconut"),
        ("ZQX Wildpreiselbeeren", "jam"),
        ("ZQX Spirelli", "pasta"),
        ("ZQX Kritharaki", "pasta"),
        ("ZQX Hühnerwürfel", "stock_cubes"),
        ("ZQX Gazpacho", "soup"),
        ("ZQX Coleslaw", "deli_salad"),
        ("ZQX Sahnewunder", "cream"),
        ("ZQX Streichgold", "butter"),
        ("ZQX Ghee", "butter"),
        ("ZQX Pecannusskerne", "pecans"),
        ("ZQX Erdnuss pikant", "peanuts"),
        ("ZQX Nusskern Mix", "trail_mix"),
        ("ZQX Mischnuesse 300g", "trail_mix"),
        ("ZQX Peterkraus im Topf", "parsley"),
        ("ZQX Oma's Schmalztopf", "lard"),
        ("ZQX Bio-Vollkorn Dinkelbrei", "baby_porridge"),
        ("ZQX Air Fryer Fajita Mix", "seasoning_mix"),
        ("ZQX Chiliwurzerl", "salami"),
        ("ZQX vegane Wurzerl", "veggie_sausage"),
        ("ZQX Baguette Thunfisch", "filled_roll"),
        ("ZQX Baguette Brötchen Ei und Kräuter", "filled_roll"),
        ("ZQX Chicken Nuggets Baguette", "filled_roll"),
        ("ZQX Baguette Kräuter", "baguette"),
        ("ZQX Baguette Tomate", "baguette"),
        ("ZQX Baguette Grande Thunfisch", "frozen_pizza"),
        ("ZQX Obstmus Apfel-Banane", "fruit_pouch"),
        ("ZQX Quetsche Mango-Pfirsich", "fruit_pouch"),
        ("ZQX Apfelmus", "applesauce"),
        ("ZQX Bio-Brotkörbchen", "bread"),
        ("ZQX Antipastimix Bunter Mix", "mixed_antipasti"),
        ("ZQX Paprika gegrillt", "mixed_antipasti"),
        ("ZQX Grill Paprika Ketchup", "ketchup"),
        ("ZQX Eisalat", "deli_salad"),
        ("ZQX Italienischer Salat", "deli_salad"),
        ("ZQX Taramasalat", "deli_salad"),
        ("ZQX Mini Blinis", "pancakes"),
        ("ZQX Paprika spitz", "bell_pepper"),
        ("ZQX Protein Snack Bar Strawberry", "protein_bar"),
        ("ZQX Proteinriegel Dark Chocolate", "protein_bar"),
        ("ZQX Müsliriegel Dark Chocolate", "cereal_bars"),
        ("ZQX Dark Chocolate", "chocolate"),
        ("ZQX Poke Cup Veggie", "ready_meal"),
        ("ZQX Veggie Fruchtbären", "gummy_bears"),
        ("ZQX Feine Ziege", "goat_cheese"),
        ("ZQX Hühnerfiletspitzen mit Sesampanade", "frozen_chicken"),
        ("ZQX Backteignuggets", "chicken_nuggets"),
        ("ZQX Kids Hühnersticks", "chicken_nuggets"),
        ("ZQX Kartoffeltopf mit Bohnen und Speck", "stew"),
        ("ZQX Alt-Wiener Suppentopf", "soup"),
        ("ZQX Pistazienkerne geröstet & gesalzen", "pistachios"),
        ("ZQX Backofen Fisch knusprig", "fish_fillet"),
        ("ZQX Bianco Modena", "balsamic_vinegar"),
        ("ZQX Biancoro di Modena", "balsamic_vinegar"),
        ("ZQX Apfelessig Walnuss", "apple_cider_vinegar"),
        ("ZQX Walnuss Schnaps", "schnapps"),
        ("ZQX Brot Walnuss", "bread"),
        ("ZQX 4D Gummy Blocks", "gummy_bears"),
        ("ZQX Gummy Mango", "gummy_bears"),
        ("ZQX Pudding Vanille-Geschmack", "pudding"),
        ("ZQX Joghurt Vanille-Geschmack", "yogurt"),
        ("ZQX Chips Sour Cream Geschmack", "crisps"),
        ("ZQX Instant Noodles Huhn Geschmack", "instant_noodles"),
        ("ZQX Pommes Salz", "seasoning_mix"),
        ("ZQX Pommes frites", "fries"),
        ("ZQX Tempura Backteig - Mischung", "baking_mix"),
        ("ZQX Hühnernuggets im Backteig", "chicken_nuggets"),
        ("ZQX Würze flüssig", "seasoning_mix"),
        ("ZQX Bio-Speise-Würze", "seasoning_mix"),
        ("ZQX Omas Suppenwürze", "seasoning_mix"),
        ("ZQX Salatwürze", "salad_dressing_mix"),
        ("ZQX Čajna pašteta", "veggie_spread"),
        ("ZQX Jetrena pašteta", "liver_sausage"),
        ("ZQX Schlemmerfilet Brokkoli mit Seelachs", "fish_bake"),
        ("ZQX Schlemmerfilet Senf", "fish_bake"),
        ("ZQX Seelachs", "pollock"),
        # A beer word beats a juice in the beer: "ZQX ORANGENSAFT BIER".
        ("ZQX Orangensaft Bier", "beer"),
        ("ZQX Grapefruit Juice Lager", "beer"),
        ("ZQX Orangensaft", "orange_juice"),
        ("ZQX Mangohälften getrocknet", "dried_mango"),
        ("ZQX Kalbs-Brust mit Knochen", "beef"),
        ("ZQX Gelier Fix", "gelatin"),
        # A mousse beside kefir is kefir, and a soup's vegetables are soup greens.
        ("ZQX Kefir Mousse Heidelbeere", "kefir"),
        ("ZQX Minestrone", "soup"),
        ("ZQX Minestrone Suppengemüse", "soup_greens"),
    ],
)
def test_food_words_from_the_austrian_blanks(name: str, expected: str) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == built_in_food_id(expected)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        # A dish holds what fills it: egg in a sandwich, cheese in pasta, a sausage in a sauce.
        ("ZQX Ei-Schnittlauch Sandwich", "sandwich"),
        ("ZQX Cannelloni Ricotta Spinat", "pasta"),
        ("ZQX Sugo Salsiccia", "pasta_sauce"),
        ("ZQX Eis Panna Cotta", "ice_cream"),
        # A cake holds its brittle, a dough its fruit, a yoghurt its tinned fruit.
        ("ZQX Lebkuchen Mandelkrokant", "cake"),
        ("ZQX Cookie Teig Banane", "cookie_dough"),
        ("ZQX Joghurt Fruchtcocktail", "yogurt"),
        # A croissant beside its ham and cheese is filled; a chocolate waffle stays a waffle.
        ("ZQX Laugencroissant Schinken Käse", "filled_roll"),
        ("ZQX Waffeln Schokolade", "waffles"),
        # Seeds are roasted with their spice.
        ("ZQX Kürbisknabberkerne Zimt", "pumpkin_seeds"),
        # A blend is named for what it seasons, but a fish with its seasoning is no blend.
        ("ZQX Fischgewürz", "seasoning_mix"),
        ("ZQX Dorade mit Grillgewürz", None),
        ("ZQX Gouda", "gouda"),
    ],
)
def test_a_carrier_holds_its_filling(name: str, expected: str | None) -> None:
    match = receipt_match(name, "spar")
    assert match is not None
    assert match.preferred == (built_in_food_id(expected) if expected else None)


def test_foods_of_one_shelf_suggest_it_and_still_search() -> None:
    # Two cheeses no word chooses between suggest the cheese shelf, but leave the search to
    # find either of them first; a dried fruit word suggests the dried fruit shelf.
    both = receipt_match("ZQX Mascarpone & Gorgonzola", "spar")
    assert both is not None
    assert (both.preferred, both.suggested_category, both.suggested_name) == (None, "cheese", None)
    dried = receipt_match("ZQX Beeren getrocknet", "spar")
    assert dried is not None
    assert (dried.preferred, dried.suggested_category) == (None, "nuts_dried_fruit")
    # A cup of several fruits suggests the fruit shelf, a mackerel or a lobster the fish shelf;
    # a yoghurt with mixed berries stays a yoghurt.
    for name, shelf in (
        ("ZQX Obstbecher Beerenmix", "fruit"),
        ("ZQX Makrelenfilets", "fish"),
        ("ZQX Hummer ganz, gekocht", "fish"),
    ):
        cup = receipt_match(name, "spar")
        assert cup is not None
        assert (cup.preferred, cup.suggested_category) == (None, shelf)
    for name in ("ZQX Joghurt Beerenmix", "ZQX Joghurt Obstsalat"):
        assert receipt_match(name, "spar") == ProductMatch(built_in_food_id("yogurt"))
