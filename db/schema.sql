-- Структура на базата данни за баничарница

CREATE TABLE categories (
    id    SERIAL PRIMARY KEY,
    name  VARCHAR(50) NOT NULL
);
CREATE UNIQUE INDEX categories_name_key ON categories (lower(name));

-- Каталог с изделия. Колоната stock се променя само от тригерите по-долу.
CREATE TABLE products (
    id           SERIAL PRIMARY KEY,
    category_id  INTEGER       NOT NULL REFERENCES categories (id),
    name         VARCHAR(80)   NOT NULL,
    price        NUMERIC(6, 2) NOT NULL CHECK (price > 0),
    stock        INTEGER       NOT NULL DEFAULT 0 CHECK (stock >= 0),
    min_stock    INTEGER       NOT NULL DEFAULT 5 CHECK (min_stock >= 0),
    active       BOOLEAN       NOT NULL DEFAULT TRUE
);
-- Две активни изделия не може да са с едно и също име
CREATE UNIQUE INDEX products_active_name_key ON products (lower(name)) WHERE active;

-- Произведени количества
CREATE TABLE production (
    id           SERIAL PRIMARY KEY,
    product_id   INTEGER     NOT NULL REFERENCES products (id),
    quantity     INTEGER     NOT NULL CHECK (quantity > 0),
    produced_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX production_produced_at_idx ON production (produced_at);

-- Една продажба (бележка) съдържа един или повече реда
CREATE TABLE sales (
    id       SERIAL PRIMARY KEY,
    sold_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sales_sold_at_idx ON sales (sold_at);

CREATE TABLE sale_items (
    sale_id     INTEGER       NOT NULL REFERENCES sales (id) ON DELETE CASCADE,
    product_id  INTEGER       NOT NULL REFERENCES products (id),
    quantity    INTEGER       NOT NULL CHECK (quantity > 0),
    unit_price  NUMERIC(6, 2) NOT NULL,  -- цената в момента на продажбата
    PRIMARY KEY (sale_id, product_id)
);
CREATE INDEX sale_items_product_idx ON sale_items (product_id);


-- Променя наличността и отказва, ако тя би станала отрицателна
CREATE OR REPLACE FUNCTION change_stock(p_product INTEGER, p_delta INTEGER)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
    v_name  products.name%TYPE;
    v_stock INTEGER;
BEGIN
    UPDATE products SET stock = stock + p_delta
    WHERE id = p_product AND stock + p_delta >= 0;

    IF NOT FOUND THEN
        SELECT name, stock INTO v_name, v_stock FROM products WHERE id = p_product;
        RAISE EXCEPTION 'Недостатъчна наличност от „%“ (налични: %).', v_name, v_stock
            USING ERRCODE = 'BN001';
    END IF;
END $$;

-- Производство: увеличава наличността; изтрит запис я намалява обратно
CREATE OR REPLACE FUNCTION production_stock() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM change_stock(NEW.product_id, NEW.quantity);
    ELSE
        PERFORM change_stock(OLD.product_id, -OLD.quantity);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER production_stock_trg
AFTER INSERT OR DELETE ON production
FOR EACH ROW EXECUTE FUNCTION production_stock();

-- Продажба: намалява наличността; анулирана продажба я връща обратно
CREATE OR REPLACE FUNCTION sale_stock() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM change_stock(NEW.product_id, -NEW.quantity);
    ELSE
        PERFORM change_stock(OLD.product_id, OLD.quantity);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER sale_stock_trg
AFTER INSERT OR DELETE ON sale_items
FOR EACH ROW EXECUTE FUNCTION sale_stock();


-- Изделията с техния вид и отметка за ниска наличност
CREATE VIEW product_list AS
SELECT p.id, p.name, c.name AS category, p.price, p.stock, p.min_stock, p.active,
       p.stock <= p.min_stock AS low
FROM products p
JOIN categories c ON c.id = p.category_id;
