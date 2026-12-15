-- Примерни данни: каталог и две седмици производство и продажби

INSERT INTO categories (name) VALUES
    ('Баници'), ('Тестени закуски'), ('Сладки'), ('Напитки');

INSERT INTO products (category_id, name, price, min_stock)
SELECT c.id, v.name, v.price, v.min_stock
FROM (VALUES
    ('Баници',          'Баница със сирене',        1.50, 15),
    ('Баници',          'Вита баница',              1.80, 10),
    ('Баници',          'Баница със спанак',        1.70, 10),
    ('Баници',          'Баница с месо',            2.10,  8),
    ('Баници',          'Тиквеник',                 1.60,  8),
    ('Тестени закуски', 'Милинка',                  1.20, 10),
    ('Тестени закуски', 'Кифла с шоколад',          1.30,  8),
    ('Тестени закуски', 'Кашкавалка',               1.40,  8),
    ('Тестени закуски', 'Геврек',                   0.80, 10),
    ('Сладки',          'Козунак парче',            1.50,  5),
    ('Сладки',          'Мекица с пудра захар',     1.00,  8),
    ('Напитки',         'Айран 300 мл',             1.00, 10),
    ('Напитки',         'Боза 250 мл',              1.10, 10)
) AS v (category, name, price, min_stock)
JOIN categories c ON c.name = v.category;

DO $$
DECLARE
    d      DATE;
    t      TIMESTAMPTZ;
    s_id   INTEGER;
    item   RECORD;
BEGIN
    PERFORM setseed(0.42);

    FOR day_no IN REVERSE 13..0 LOOP
        d := current_date - day_no;

        -- Сутрешно производство: допълва до дневното количество.
        -- Днес три изделия още не са изпечени, за да има ниски наличности.
        INSERT INTO production (product_id, quantity, produced_at)
        SELECT id, min_stock * 4 - stock, least(d + time '06:00', now())
        FROM products
        WHERE stock < min_stock * 4
          AND (day_no > 0 OR name NOT IN ('Вита баница', 'Геврек', 'Боза 250 мл'))
        ORDER BY id;

        -- Повечето клиенти идват сутрин
        FOR t IN
            SELECT d + time '07:00' + interval '11 hours' * power(random(), 1.8)
            FROM generate_series(1, 110)
            ORDER BY 1
        LOOP
            EXIT WHEN t > now();

            s_id := NULL;
            FOR item IN
                SELECT id, price, stock FROM products
                WHERE stock > 0
                ORDER BY -ln(1 - random()) / min_stock
                LIMIT 1 + floor(random() * 2.5)
            LOOP
                IF s_id IS NULL THEN
                    INSERT INTO sales (sold_at) VALUES (t) RETURNING id INTO s_id;
                END IF;
                INSERT INTO sale_items (sale_id, product_id, quantity, unit_price)
                VALUES (s_id, item.id, least(item.stock, 1 + floor(random() * 2.3)), item.price);
            END LOOP;
        END LOOP;
    END LOOP;
END $$;
