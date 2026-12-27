#!/usr/bin/env python3
"""
TEST ONLY (run.sh test): the chat's cart against a real OpenCart.

    cart_checks.py <4|3> <base> <base of store 1> <db> <site dir> <secret of store 0> <secret of store 1> [shop-on|shop-off]

`shop-on` only puts the products below in the shop and turns the chat's cart
on, for a browser to look at (e2e/shopRealStore.spec.ts); `shop-off` takes them
out again.

What was added is always read back from OpenCart's own cart table, and from its
own cart page in a separate request, never from the answer of the endpoint
under test. The authorization is signed here with the test installation's
secret, the way Web Yar's server signs it.
"""
import base64, hashlib, hmac, json, os, re, subprocess, sys, threading, time, uuid
import requests
import oc_admin
from oc_admin import Admin
from storefront import login, logout, context

oc_admin.log = lambda *a, **k: None  # keep stdout for the summary

MAJOR, BASE, BASE1, DB, SITE, SECRET, SECRET1 = int(sys.argv[1]), *sys.argv[2:8]
INST, INST1 = '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'
ROUTE = 'extension/webyar/module/webyar.cart&language=en-gb' if MAJOR == 4 else 'extension/module/webyar/cart'
LANGUAGE = '&language=en-gb' if MAJOR == 4 else ''
passed, failures = [], []


def check(name, ok, seen=None):
    (passed if ok else failures).append(name if ok else f'{name}: {json.dumps(seen, ensure_ascii=False, default=str)[:500]}')


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()


def auth(pid, secret=SECRET, now=None, **change):
    iat = int(now or time.time())
    payload = {'v': 1, 'iid': INST, 'cid': 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'st': '0', 'org': BASE.rstrip('/'), 'pid': str(pid),
               'iat': iat, 'exp': iat + 120, 'n': os.urandom(16).hex(), **change}
    body = b64(json.dumps(payload, separators=(',', ':')).encode())
    return body + '.' + b64(hmac.new(secret.encode(), ('shop-cart/1\n' + body).encode(), hashlib.sha256).digest())


def sql(q):
    return subprocess.run(['mariadb', '--socket=/tmp/wyoc/my.sock', '--default-character-set=utf8mb4', '-uroot', '-N', '-B', DB, '-e', q], check=True, text=True, capture_output=True).stdout.strip()


def setting(key, value, store=0):
    sql(f"UPDATE oc_setting SET value='{value}' WHERE `key`='{key}' AND store_id={store}")


def post(s, body, headers=None, timeout=30, base=BASE):
    return s.post(f'{base}index.php?route={ROUTE}', data=json.dumps(body).encode(), timeout=timeout,
                  headers={'Content-Type': 'application/json', 'Origin': base.rstrip('/'), 'Sec-Fetch-Site': 'same-origin', **(headers or {})})


class Visitor:
    def __init__(self, email=None, base=BASE):
        self.base = base
        self.s = login(MAJOR, base, email, 'Test12345!') if email else requests.Session()
        self.token = ''

    def open(self, pid, **k):
        a = post(self.s, {'op': 'open', 'authorization': k.get('authorization') or auth(pid), 'product_id': str(pid)}, base=self.base).json()
        self.token = a.get('token', self.token)
        return a

    def quote(self, pid, options=None, quantity=1, **k):
        return post(self.s, {'op': 'quote', 'authorization': k.get('authorization') or auth(pid), 'token': k.get('token', self.token), 'product_id': str(pid),
                             'options': options or {}, 'quantity': quantity}, base=self.base).json()

    def add(self, pid, quote, key=None, **k):
        return post(self.s, {'op': 'add', 'authorization': k.get('authorization') or auth(pid), 'token': k.get('token', self.token), 'quote': quote,
                             'key': key or str(uuid.uuid4())}, timeout=k.get('timeout', 30), base=self.base).json()

    def state(self, key):
        return post(self.s, {'op': 'state', 'token': self.token, 'key': key}, base=self.base).json()

    def buy(self, pid, options=None, quantity=1):
        self.open(pid)
        return self.add(pid, self.quote(pid, options, quantity)['quote'])

    def rows(self):
        """OpenCart's own cart table, for this browser's session."""
        sid = self.s.cookies.get('OCSESSID')
        out = sql(f"SELECT product_id, quantity, `option`, customer_id FROM oc_cart WHERE session_id='{sid}' ORDER BY cart_id")
        return [{'product': int(p), 'quantity': int(n), 'option': json.loads(o.replace('\\\\', '\\')), 'customer': int(c)} for p, n, o, c in (l.split('\t') for l in out.splitlines())]

    def lines(self):
        out = {}
        for r in self.rows():
            out[r['product']] = out.get(r['product'], 0) + r['quantity']
        return out

    def page(self):
        """The shop's own cart page, as text."""
        return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', self.s.get(f'{self.base}index.php?route=checkout/cart{LANGUAGE}').text))


def together(*calls):
    out = [None] * len(calls)
    def run(i):
        try:
            out[i] = calls[i]()
        except Exception as e:  # noqa: BLE001 - what a cut request looks like
            out[i] = {'lost': type(e).__name__}
    ts = [threading.Thread(target=run, args=(i,)) for i in range(len(calls))]
    [t.start() for t in ts]
    [t.join() for t in ts]
    return out


# ─── The shop: OpenCart's demo catalogue and these (its own tables, no change to its code) ───
SHOE, PLAIN, FEW, THREES, SOLD, OFF, LATER, FILED, PLAN, WORDS, ELSEWHERE, TIERS, EMPTY = range(901, 914)
PRODUCTS = {SHOE: ('Runner shoe &amp; laces', 100, 10, 9), PLAIN: ('Plain cap', 3.333, 100, 9), FEW: ('Few', 10, 4, 0), THREES: ('Threes', 2, 100, 0),
            SOLD: ('Sold out', 5, 0, 0), OFF: ('Off', 5, 9, 0), LATER: ('Later', 5, 9, 0), FILED: ('Engraved', 5, 9, 0), PLAN: ('Magazine', 5, 9, 0),
            WORDS: ('Card', 5, 9, 0), ELSEWHERE: ('Elsewhere', 5, 9, 0), TIERS: ('Tiers', 10, 100, 0), EMPTY: ('Empty', 5, 9, 0)}
ids = f'BETWEEN {SHOE} AND {EMPTY}'


def seed():
    sql('; '.join(f'DELETE FROM oc_{t} WHERE product_id {ids}' for t in ('product', 'product_description', 'product_to_store', 'product_option', 'product_option_value', 'product_discount')))
    sql("DELETE FROM oc_option WHERE option_id BETWEEN 901 AND 903; DELETE FROM oc_option_description WHERE option_id BETWEEN 901 AND 903; DELETE FROM oc_option_value WHERE option_id BETWEEN 901 AND 903; DELETE FROM oc_option_value_description WHERE option_id BETWEEN 901 AND 903; DELETE FROM oc_cart; DROP TRIGGER IF EXISTS wy_fault; DROP TRIGGER IF EXISTS wy_fault_key")
    q = ["SET sql_mode=''"]
    for pid, (name, price, stock, tax) in PRODUCTS.items():
        q.append(f"INSERT INTO oc_product SET product_id={pid}, model='WY{pid}', quantity={stock}, stock_status_id=5, manufacturer_id=8, image='', price={price}, tax_class_id={tax}, date_available='{'2099-01-01' if pid == LATER else '2020-01-01'}', minimum={3 if pid == THREES else 1}, status={0 if pid == OFF else 1}, shipping=1, subtract=1" + (", variant='{}', override='{}'" if MAJOR == 4 else ''))
        q += [f"INSERT INTO oc_product_description SET product_id={pid}, language_id={l}, name='{name}', description='', tag='', meta_title='', meta_description='', meta_keyword=''" for l in (1, 2)]
        q.append(f"INSERT INTO oc_product_to_store SET product_id={pid}, store_id={1 if pid == ELSEWHERE else 0}")
    q.append(f"INSERT INTO oc_product_to_store SET product_id={PLAIN}, store_id=1")
    for oid, kind, name, values in ((901, 'radio', 'Colour', {911: 'Black', 912: 'White &amp; gold'}), (902, 'select', 'Size', {921: '41', 922: '42', 923: '43'}), (903, 'checkbox', 'Extras', {931: 'Box', 932: 'Card'})):
        q.append(f"INSERT INTO oc_option SET option_id={oid}, type='{kind}', sort_order={oid}")
        for l in (1, 2):
            q.append(f"INSERT INTO oc_option_description SET option_id={oid}, language_id={l}, name='{name}'")
            q += [f"INSERT INTO oc_option_value_description SET option_value_id={v}, language_id={l}, option_id={oid}, name='{n}'" for v, n in values.items()]
        q += [f"INSERT INTO oc_option_value SET option_value_id={v}, option_id={oid}, image='', sort_order={v}" for v in values]
        q.append(f"INSERT INTO oc_product_option SET product_option_id={9000 + oid}, product_id={SHOE}, option_id={oid}, value='', required={0 if oid == 903 else 1}")
    stock = {911: (10, 0, '+'), 912: (10, 5, '+'), 921: (10, 0, '+'), 922: (5, 0, '+'), 923: (0, 0, '+'), 931: (10, 2, '+'), 932: (10, 1, '-')}
    q += [f"INSERT INTO oc_product_option_value SET product_option_value_id={9000 + v}, product_option_id={9901 + (v - 911) // 10}, product_id={SHOE}, option_id={901 + (v - 911) // 10}, option_value_id={v}, quantity={n}, subtract=1, price={p}, price_prefix='{x}', points=0, points_prefix='+', weight=0, weight_prefix='+'" for v, (n, p, x) in stock.items()]
    text = sql("SELECT MIN(option_id) FROM oc_option WHERE type='text'")
    area = sql("SELECT MIN(option_id) FROM oc_option WHERE type='textarea'")
    file = sql("SELECT MIN(option_id) FROM oc_option WHERE type='file'")
    q += [f"INSERT INTO oc_product_option SET product_option_id=9951, product_id={WORDS}, option_id={text}, value='', required=1",
          f"INSERT INTO oc_product_option SET product_option_id=9952, product_id={WORDS}, option_id={area}, value='', required=0",
          f"INSERT INTO oc_product_option SET product_option_id=9953, product_id={FILED}, option_id={file}, value='', required=0",
          f"INSERT INTO oc_product_option SET product_option_id=9954, product_id={EMPTY}, option_id=901, value='', required=1"]
    extra = ", type='F', special=0" if MAJOR == 4 and sql("SHOW COLUMNS FROM oc_product_discount LIKE 'special'") else ''
    q.append(f"INSERT INTO oc_product_discount SET product_id={TIERS}, customer_group_id=1, quantity=5, priority=1, price=8{extra}, date_start='0000-00-00', date_end='0000-00-00'")
    q.append(f"INSERT INTO oc_product_discount SET product_id={PLAIN}, customer_group_id=2, quantity=1, priority=1, price=2{extra}, date_start='0000-00-00', date_end='0000-00-00'")
    if MAJOR == 4:
        q += ["DELETE FROM oc_subscription_plan WHERE subscription_plan_id=901; DELETE FROM oc_subscription_plan_description WHERE subscription_plan_id=901; DELETE FROM oc_product_subscription WHERE subscription_plan_id=901",
              "INSERT INTO oc_subscription_plan SET subscription_plan_id=901, status=1, frequency='month', duration=1, cycle=1", "INSERT INTO oc_subscription_plan_description SET subscription_plan_id=901, language_id=1, name='Monthly'",
              f"INSERT INTO oc_product_subscription SET product_id={PLAN}, subscription_plan_id=901, customer_group_id=1"]
    else:
        q += ["DELETE FROM oc_recurring WHERE recurring_id=901; DELETE FROM oc_recurring_description WHERE recurring_id=901; DELETE FROM oc_product_recurring WHERE recurring_id=901",
              "INSERT INTO oc_recurring SET recurring_id=901, status=1, frequency='month', duration=1, cycle=1", "INSERT INTO oc_recurring_description SET recurring_id=901, language_id=1, name='Monthly'",
              f"INSERT INTO oc_product_recurring SET product_id={PLAN}, recurring_id=901, customer_group_id=1"]
    sql(';\n'.join(q))
    for k, v in {'config_customer_price': 0, 'config_stock_display': 0, 'config_stock_checkout': 0, 'config_currency': 'USD'}.items():
        setting(k, v)


def fault(name=None):
    """What a broken shop does, by its database: `slow_before` and `slow_after` the write, one that refuses it, one that breaks right after it, one that takes fewer."""
    sql('DROP TRIGGER IF EXISTS wy_fault; DROP TRIGGER IF EXISTS wy_fault_key')
    for event, trigger in (('INSERT', 'wy_fault'), ('UPDATE', 'wy_fault_key')):
        on, body = 'oc_cart', None
        if name == 'slow_before':
            body = f'BEFORE {event} ON oc_cart FOR EACH ROW DO SLEEP(4)'
        elif name == 'refuse' and event == 'INSERT':
            body = "BEFORE INSERT ON oc_cart FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='secret detail'"
        elif name == 'slow_after' and event == 'UPDATE':
            body = 'BEFORE UPDATE ON oc_webyar_cart_key FOR EACH ROW DO SLEEP(4)'
        elif name == 'die_after' and event == 'UPDATE':
            body = "BEFORE UPDATE ON oc_webyar_cart_key FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='secret detail'"
        elif name == 'fewer' and event == 'INSERT':
            body = 'BEFORE INSERT ON oc_cart FOR EACH ROW SET NEW.quantity = 1'
        if body:
            sql(f'CREATE TRIGGER {trigger} {body}')


C, S, X = '9901', '9902', '9903'
BLACK, WHITE, S41, S42, S43, BOX, CARD = '9911', '9912', '9921', '9922', '9923', '9931', '9932'
BLACK42 = {C: BLACK, S: S42}
form = {'module_webyar_status': '1', 'module_webyar_auto_update': '1', 'module_webyar_orders': '1', 'module_webyar_reviews': '1', 'widget[0]': '1', 'widget[1]': '1'}
admin = Admin(MAJOR, BASE, 'admin', 'Admin12345!')


def switch(on, **more):
    html, csrf = admin.page()
    return html, admin.post('save', {**form, 'module_webyar_cart': '1' if on else '0', 'webyar_csrf': csrf, **more})


def clear():
    switch(False)
    sql(f"DELETE FROM oc_coupon WHERE coupon_id=901; DELETE FROM oc_cart; DELETE FROM oc_webyar_cart_key; " + '; '.join(f'DELETE FROM oc_{t} WHERE product_id {ids}' for t in ('product', 'product_description', 'product_to_store', 'product_option', 'product_option_value', 'product_discount')))


if sys.argv[8:] == ['shop-off']:
    clear()
    sys.exit(0)
seed()
if sys.argv[8:] == ['shop-on']:
    switch(True)
    sys.exit(0)

# ─── Off until the owner turns it on, in the shop's own admin ───
product_page = lambda pid=SHOE, base=BASE: requests.get(f'{base}index.php?route=product/product&product_id={pid}{LANGUAGE}').text
switch(False)
v = Visitor()
check('off by default: the page offers no cart, but says the product', 'data-commerce-cart-url' not in product_page() and f"'data-commerce-product',\"{SHOE}\"" in product_page(), re.findall(r'[^;]*commerce-product[^;]*', product_page()))
check('off: nothing is answered', v.open(SHOE) == {'ok': False, 'code': 'not_allowed'})
sql('DROP TABLE oc_webyar_cart_key')  # a shop that was installed by the version before
html, saved = switch(True)
check('the settings page has the switch, off', re.search(r'name="module_webyar_cart" value="1"[^>]*form="wy-settings">', html) is not None, re.findall(r'<input[^>]*module_webyar_cart[^>]*>', html))
check('turned on: saved, and the table an older version did not have is there', 'success' in saved and sql("SHOW TABLES LIKE 'oc_webyar_cart_key'") != '', saved)
check('the page shows it on afterwards', re.search(r'name="module_webyar_cart" value="1"[^>]* checked>', admin.page()[0]) is not None)
html = product_page()
cart_url = [u.replace('\\/', '/').replace('\\u0026', '&') for u in re.findall(r"commerce-cart-url['\"], ?\"([^\"]+)\"", html)]
check('the page tells its own address of the cart', cart_url == [f'{BASE}index.php?route={ROUTE}'], [cart_url, re.findall(r'.{0,40}commerce-cart-url.{0,150}', html)])
check('a page that is no product names none', 'commerce-product' not in requests.get(BASE).text and 'commerce-cart-url' in requests.get(BASE).text)

# ─── The product and its options ───
a = v.open(SHOE)
p = a.get('product', {})
check('open: a guest gets a session and a token', a.get('ok') and bool(v.token) and v.s.cookies.get('OCSESSID'), a)
check('open: name as plain text', p.get('name') == 'Runner shoe & laces', p.get('name'))
check('open: options by OpenCart\'s own ids', [(o['id'], o['type'], o['required'], [x['id'] for x in o['values']]) for o in p.get('options', [])] == [(C, 'choice', True, [BLACK, WHITE]), (S, 'choice', True, [S41, S42, S43]), (X, 'choices', False, [BOX, CARD])], p.get('options'))
check('open: names and what each adds, as on the page', [(x['name'], x['price_delta']) for x in p['options'][0]['values']] == [('Black', None), ('White & gold', '+$8.00')], p['options'][0])
check('open: a value that is sold out', [x['available'] for x in p['options'][1]['values']] == [True, True, False], p['options'][1])
check('open: OpenCart has no list of combinations, and none is made up', 'combinations' in p and p['combinations'] is None)
check('open: no price before a choice that decides it, no maximum where stock is not shown', p.get('price') is None and p.get('maximum') is None and p.get('minimum') == 1, p)
check('open: nothing is in the cart', v.rows() == [])

# ─── Guest: black in 42 ───
q = v.quote(SHOE, BLACK42, 2)
check('quote: price with tax, by the shop', q.get('ok') and (q['unit_price']['amount'], q['total']['amount'], q['unit_price']['currency'], q['unit_price']['formatted']) == ('122.00', '244.00', 'USD', '$122.00'), q)
check('quote: the words of the choice', q.get('selection') == [{'name': 'Colour', 'value': 'Black'}, {'name': 'Size', 'value': '42'}], q.get('selection'))
check('quote: the number left is not told where the shop does not', q.get('left') is None and q.get('stock') == 'in_stock', q)
check('quote: leaves no trace in the cart', v.rows() == [], v.rows())
key = str(uuid.uuid4())
a = v.add(SHOE, q['quote'], key)
check('add: guest, black 42, two of them in OpenCart\'s cart', a.get('added') is True and a.get('cart_quantity') == 2 and v.rows() == [{'product': SHOE, 'quantity': 2, 'option': BLACK42, 'customer': 0}], [a, v.rows()])
check('add: the shop\'s cart page has the price that was confirmed', '$122.00' in v.page() and '$244.00' in v.page() and 'Black' in v.page(), v.page()[-1500:])
native = f'{BASE}index.php?route=checkout/cart{".add" if MAJOR == 4 else "/add"}{LANGUAGE}'
v.s.post(native, data={'product_id': SHOE, 'quantity': 1, f'option[{C}]': BLACK, f'option[{S}]': S42})
check('native: the shop\'s own form adds to the same line', len(v.rows()) == 1 and v.lines() == {SHOE: 3}, v.rows())
r = a.get('refresh', {})
piece = v.s.get(r.get('url', BASE)).text
check('add: what the page loads again is this shop\'s own cart button', r.get('kind') == 'load' and r['url'].startswith(BASE) and r['into'] == '#cart' and '3 item(s)' in piece and 'id="cart"' in html and ((r['from'] == '#cart > *') == ('id="cart"' in piece)), [r, piece[:300]])
check('add: the cart address is the shop\'s', a['cart_url'].startswith(BASE) and 'checkout/cart' in a['cart_url'], a)

# ─── The same key ───
again = v.add(SHOE, q['quote'], key)
check('same key again: the same answer, nothing added', again.get('added') is True and v.lines() == {SHOE: 3}, [again, v.lines()])
other = v.quote(SHOE, BLACK42, 1)
check('same key, another quote: conflict', v.add(SHOE, other['quote'], key).get('code') == 'key_conflict' and v.lines() == {SHOE: 3})
check('state: done, with the cart', (lambda s: s.get('state') == 'done' and s.get('cart_quantity') == 3)(v.state(key)), v.state(key))
late, q = str(uuid.uuid4()), v.quote(SHOE, BLACK42)['quote']
had = v.rows()
check('state: a key never used is none for good: an add that comes with it later adds nothing', v.state(late) == {'ok': True, 'state': 'none'} and v.add(SHOE, q, late).get('code') == 'key_conflict' and v.rows() == had and v.state(late) == {'ok': True, 'state': 'none'}, v.rows())
w = Visitor()
w.open(SHOE)
check('another visitor\'s key: none, and refused', w.state(key).get('state') == 'none' and w.add(SHOE, w.quote(SHOE, BLACK42)['quote'], key).get('code') == 'key_conflict' and w.rows() == [])
check('another visitor\'s quote', w.add(SHOE, other['quote']).get('code') == 'session_changed' and w.rows() == [])
check('another visitor\'s token', w.quote(SHOE, BLACK42, token=v.token).get('code') == 'session_changed')

# ─── Options ───
check('a sold-out value is not sold', v.quote(SHOE, {C: BLACK, S: S43}).get('code') == 'out_of_stock')
check('a choice is missing', v.quote(SHOE, {C: BLACK}).get('code') == 'options_required')
check('a value of another option', v.quote(SHOE, {C: S42, S: S42}).get('code') == 'options_invalid')
check('an option of another product', v.quote(SHOE, {**BLACK42, '226': '15'}).get('code') == 'options_invalid')
check('a list where one is meant, and one where a list is', v.quote(SHOE, {C: [BLACK], S: S42}).get('code') == 'options_invalid' and v.quote(SHOE, {**BLACK42, X: BOX}).get('code') == 'options_invalid')
check('the same extra twice', v.quote(SHOE, {**BLACK42, X: [BOX, BOX]}).get('code') == 'options_invalid')
m = Visitor()
m.open(SHOE)
q = m.quote(SHOE, {C: WHITE, S: S42, X: [CARD, BOX]})
check('white with both extras: 100 + 5 + 2 - 1, taxed', q['unit_price']['amount'] == '129.20' and q['selection'][2] == {'name': 'Extras', 'value': 'Box, Card'}, q)
m.add(SHOE, q['quote'])
check('extras in OpenCart\'s own shape', m.rows()[0]['option'] == {C: WHITE, S: S42, X: [BOX, CARD]} and '$129.20' in m.page(), m.rows())
m.open(WORDS)
check('a text that is required', m.quote(WORDS, {'9951': '  '}).get('code') == 'options_required' and m.quote(WORDS, {'9951': 'x' * 501}).get('code') == 'options_invalid')
q = m.quote(WORDS, {'9951': ' Für "Åsa" <b>& سارا</b> ', '9952': 'one\r\ntwo'})
m.add(WORDS, q['quote'])
check('a text is kept as OpenCart keeps its forms\', and shown as written', m.rows()[1]['option'] == {'9951': 'Für &quot;Åsa&quot; &lt;b&gt;&amp; سارا&lt;/b&gt;', '9952': 'one\ntwo'} and q['selection'][0]['value'] == 'Für "Åsa" <b>& سارا</b>' and '<b>& سارا' not in m.s.get(f'{BASE}index.php?route=checkout/cart{LANGUAGE}').text, [m.rows(), q])
if sql("SHOW COLUMNS FROM oc_option LIKE 'validation'"):
    text = sql('SELECT option_id FROM oc_product_option WHERE product_option_id=9951')
    old = sql(f'SELECT COALESCE(validation, "") FROM oc_option WHERE option_id={text}')
    sql(f"UPDATE oc_option SET validation='/^[A-Z]{{3}}$/' WHERE option_id={text}")
    check('a text the shop has a rule for', m.quote(WORDS, {'9951': 'abc'}).get('code') == 'options_invalid' and m.quote(WORDS, {'9951': 'ABC'}).get('ok'))
    sql(f"UPDATE oc_option SET validation='{old}' WHERE option_id={text}")

# ─── Quantity and stock, with what is in the cart ───
check('five pairs of 42, three held: two more', v.quote(SHOE, BLACK42, 2).get('ok') and v.quote(SHOE, BLACK42, 3).get('code') == 'quantity_invalid' and 'maximum' not in v.quote(SHOE, BLACK42, 3), v.quote(SHOE, BLACK42, 3))
check('white 42 is from the same five', v.quote(SHOE, {C: WHITE, S: S42}, 3).get('code') == 'quantity_invalid' and v.quote(SHOE, {C: WHITE, S: S41}, 7).get('ok') and v.quote(SHOE, {C: WHITE, S: S41}, 8).get('code') == 'quantity_invalid')
check('zero, and a fraction', v.quote(SHOE, BLACK42, 0).get('code') == 'quantity_invalid' and v.quote(SHOE, BLACK42, 1.5).get('code') == 'invalid_request')
n = Visitor()
n.open(FEW)
check('the last ones', n.add(FEW, n.quote(FEW, quantity=4)['quote']).get('added') and n.quote(FEW).get('code') == 'out_of_stock' and n.lines() == {FEW: 4})
n.open(THREES)
r = [n.quote(THREES, quantity=i) for i in (1, 3)]
check('a minimum of the shop', r[0] == {'ok': False, 'code': 'quantity_invalid', 'minimum': 3} and r[1].get('ok'), r)
n.add(THREES, r[1]['quote'])
check('which what is held already meets', n.quote(THREES).get('ok'))
check('sold out', n.open(SOLD).get('ok') and n.quote(SOLD).get('code') == 'out_of_stock')
n.open(TIERS)
r = n.quote(TIERS, quantity=4), n.quote(TIERS, quantity=5)
check('a price for five', r[0]['unit_price']['amount'] == '10.00' and (r[1]['unit_price']['amount'], r[1]['total']['amount']) == ('8.00', '40.00'), r)
n.add(TIERS, r[0]['quote'])
check('the fifth makes them all cheaper, as in the cart', n.quote(TIERS)['unit_price']['amount'] == '8.00')
setting('config_stock_display', 1)
t = Visitor()
a = t.open(FEW)
check('the number left, once the shop shows it', a['product']['maximum'] == 4 and t.quote(FEW).get('left') == 4 and t.quote(FEW, quantity=5) == {'ok': False, 'code': 'quantity_invalid', 'minimum': 1, 'maximum': 4}, [a, t.quote(FEW)])
setting('config_stock_display', 0)
setting('config_stock_checkout', 1)
check('a shop that sells what it has not: said', t.quote(FEW, quantity=5).get('stock') == 'backorder' and t.quote(FEW, quantity=4).get('stock') == 'in_stock' and t.quote(SOLD).get('code') is None)
setting('config_stock_checkout', 0)

# ─── What is not sold here, and prices that are not shown ───
codes = {k: Visitor().open(pid).get('code') for k, pid in {'file': FILED, 'plan': PLAN, 'no values': EMPTY, 'off': OFF, 'later': LATER, 'another store': ELSEWHERE, 'none': 99999}.items()}
check('not sold from the chat', codes == {'file': 'unsupported_product', 'plan': 'unsupported_product', 'no values': 'unsupported_product', 'off': 'product_not_found', 'later': 'product_not_found', 'another store': 'product_not_found', 'none': 'product_not_found'}, codes)
if MAJOR == 4:
    sql(f'UPDATE oc_product SET master_id={SHOE} WHERE product_id={PLAIN}')
    check('a variant is chosen on its own page', Visitor().open(PLAIN).get('code') == 'unsupported_product')
    sql(f'UPDATE oc_product SET master_id=0 WHERE product_id={PLAIN}')
setting('config_customer_price', 1)
g = Visitor()
r = [post(g.s, {'op': 'open', 'authorization': auth(SHOE), 'product_id': str(SHOE)}), post(v.s, {'op': 'quote', 'authorization': auth(SHOE), 'token': v.token, 'product_id': str(SHOE), 'options': BLACK42, 'quantity': 1}), post(v.s, {'op': 'add', 'authorization': auth(SHOE), 'token': v.token, 'quote': other['quote'], 'key': str(uuid.uuid4())})]
check('hidden price: told to no guest, by no operation', all(x.json() == {'ok': False, 'code': 'price_hidden'} for x in r) and v.lines() == {SHOE: 3}, [x.text for x in r])
ali = Visitor('ali@example.test')
check('signed in: the price that guests do not see', ali.open(PLAIN).get('product', {}).get('price', {}).get('amount') == '6.00', ali.open(PLAIN))
setting('config_customer_price', 0)

# ─── Signed-in customers, their own price ───
check('signed in: added to the customer\'s cart', ali.buy(PLAIN).get('added') and ali.rows() == [{'product': PLAIN, 'quantity': 1, 'option': [], 'customer': 101}], ali.rows())
bita = Visitor('bita@example.test')
bita.open(PLAIN)
q = bita.quote(PLAIN)
check('a group\'s own price', q['unit_price']['amount'] == '2.00' and bita.add(PLAIN, q['quote']).get('added') and q['unit_price']['formatted'] in bita.page() and q['unit_price']['amount'] != Visitor('ali@example.test').open(PLAIN)['product']['price']['amount'], q)

# ─── Logout, login, another customer in the same browser ───
x = Visitor('ali@example.test')
x.open(PLAIN)
q, old, before = x.quote(PLAIN), x.token, sql('SELECT SUM(quantity) FROM oc_cart')
logout(MAJOR, BASE, x.s)
check('after logout', x.add(PLAIN, q['quote']).get('code') == 'session_changed' and x.open(PLAIN).get('ok') and x.token != old and x.add(PLAIN, q['quote']).get('code') == 'session_changed', x.rows())
check('and nothing was added to anyone\'s', int(sql('SELECT SUM(quantity) FROM oc_cart')) == int(before))
y = Visitor()
y.open(PLAIN)
q, old = y.quote(PLAIN), y.token
if MAJOR == 4:
    page = y.s.get(f'{BASE}index.php?route=account/login&language=en-gb').text
    y.s.post(re.search(r'action="([^"]*account/login\.login[^"]*)"', page).group(1).replace('&amp;', '&'), data={'email': 'bita@example.test', 'password': 'Test12345!'})
else:
    y.s.post(f'{BASE}index.php?route=account/login', data={'email': 'bita@example.test', 'password': 'Test12345!'}, allow_redirects=False)
y.page()  # OpenCart moves the customer's cart to this browser
before = y.lines()
check('a guest who signs in starts again', y.add(PLAIN, q['quote'], token=old).get('code') == 'session_changed' and y.lines() == before and y.buy(PLAIN).get('added') and y.lines()[PLAIN] == before.get(PLAIN, 0) + 1, [before, y.lines()])

# ─── The visitor's own currency ───
z = Visitor()
z.open(PLAIN)
z.s.post(f'{BASE}index.php?route=common/currency{".save" if MAJOR == 4 else "/currency"}{LANGUAGE}', data={'code': 'IRT', 'redirect': BASE}, allow_redirects=False)
q = z.quote(PLAIN, quantity=3)
check('the currency the visitor chose', q['unit_price'] == {'amount': '299980', 'currency': 'IRT', 'formatted': q['unit_price']['formatted']} and 'تومان' in q['unit_price']['formatted'] and q['unit_price']['formatted'] in re.sub(r'\s+', ' ', z.s.get(f'{BASE}index.php?route=product/product&product_id={PLAIN}{LANGUAGE}').text), q)
z.s.post(f'{BASE}index.php?route=common/currency{".save" if MAJOR == 4 else "/currency"}{LANGUAGE}', data={'code': 'USD', 'redirect': BASE}, allow_redirects=False)
check('and a price in the other one is asked again', z.add(PLAIN, q['quote']).get('code') == 'price_changed' and z.rows() == [])

# ─── A price that changed ───
q = z.quote(PLAIN, quantity=3)
page = product_page(PLAIN)
check('the price is the one the product\'s page shows', q['unit_price']['formatted'] == '$6.00' and '$6.00' in page and q['total']['amount'] == '18.00', q)
sql(f'UPDATE oc_product SET price=5 WHERE product_id={PLAIN}')
k = str(uuid.uuid4())
r = z.add(PLAIN, q['quote'], k)
check('price changed: nothing added, the new price is told', r.get('code') == 'price_changed' and r['quote']['unit_price']['amount'] == '8.00' and z.rows() == [], r)
check('price changed: nothing of the key is kept, the new quote works', z.state(k).get('state') == 'none' and z.add(PLAIN, r['quote']['quote']).get('added') and '$8.00' in z.page() and z.lines() == {PLAIN: 3}, z.rows())
q = z.quote(PLAIN)
sql(f'UPDATE oc_product SET quantity=3 WHERE product_id={PLAIN}')
check('sold out between the two', z.add(PLAIN, q['quote']).get('code') == 'out_of_stock' and z.lines() == {PLAIN: 3})
sql(f'UPDATE oc_product SET quantity=100, price=3.333 WHERE product_id={PLAIN}')
q = z.quote(SHOE, BLACK42)
sql(f'UPDATE oc_product_option_value SET product_id=0 WHERE product_option_value_id={S42}')
check('the size went away', z.add(SHOE, q['quote']).get('code') == 'options_invalid' and SHOE not in z.lines())
sql(f'UPDATE oc_product_option_value SET product_id={SHOE} WHERE product_option_value_id={S42}')

# ─── Two at once ───
d = Visitor()
d.open(PLAIN)
q, k = d.quote(PLAIN)['quote'], str(uuid.uuid4())
r = together(*[lambda: d.add(PLAIN, q, k)] * 5)
check('five clicks with one key: one added', d.lines() == {PLAIN: 1} and all(x.get('added') or x.get('code') == 'busy' for x in r) and any(x.get('added') for x in r), [r, d.lines()])
e = Visitor()
e.open(PLAIN)
qs = [e.quote(PLAIN)['quote'], e.quote(SHOE, {C: WHITE, S: S41})['quote'], e.quote(THREES, quantity=3)['quote']]
r = together(lambda: e.add(PLAIN, qs[0]), lambda: e.add(SHOE, qs[1]), lambda: e.add(THREES, qs[2]))
check('three tabs at once: nobody\'s line is lost', all(x.get('added') for x in r) and e.lines() == {PLAIN: 1, SHOE: 1, THREES: 3}, [r, e.lines()])
f = Visitor()
f.open(FEW)
q = f.quote(FEW, quantity=3)['quote']
r = together(*[lambda: f.add(FEW, q)] * 3)
check('three tabs for the last four: never more than there are', f.lines() == {FEW: 3} and sorted(str(x.get('code')) for x in r) == ['None', 'quantity_invalid', 'quantity_invalid'], [r, f.lines()])

# ─── The answer is lost ───
h = Visitor()
h.open(PLAIN)
for name in ('slow_after', 'slow_before'):
    q, k, before = h.quote(PLAIN)['quote'], str(uuid.uuid4()), h.lines().get(PLAIN, 0)
    fault(name)
    r = together(lambda: h.add(PLAIN, q, k, timeout=0.8))[0]
    asked = time.time()
    mid = h.state(k)
    # (OpenCart cleans old lines out of the cart table on every request, which waits behind the write that sleeps here:
    # the question may be answered only once the line is in, and then "done" is the truth.)
    waited = name == 'slow_before' and mid.get('state') == 'done' and time.time() - asked > 2
    time.sleep(5)
    fault()
    end = h.state(k)
    check(f'cut, {name} the write: lost, pending, then done', 'lost' in r and (mid.get('state') == 'pending' or waited) and end.get('state') == 'done', [r, mid, end])
    check(f'cut, {name} the write: sent again, still one', h.add(PLAIN, q, k).get('added') and h.lines()[PLAIN] == before + 1, h.lines())
for how, pid, added in (('die_after', PLAIN, 1), ('refuse', TIERS, 0), ('fewer', THREES, 1)):
    h.open(pid)
    q, k, before = h.quote(pid, quantity=3 if pid == THREES else 1)['quote'], str(uuid.uuid4()), h.lines().get(pid, 0)
    fault(how)
    r = post(h.s, {'op': 'add', 'authorization': auth(pid), 'token': h.token, 'quote': q, 'key': k})
    fault()
    first, now = h.state(k), h.lines().get(pid, 0)
    check(f'{how}: never said to be added, never said not to be', r.json() == {'ok': False, 'code': 'busy'} and first.get('state') == 'pending' and first.get('cart_url', '').startswith(BASE) and now == before + added and 'secret detail' not in r.text, [r.text, first, now])
    sql(f"UPDATE oc_webyar_cart_key SET created_at=created_at-61 WHERE key_hash='{hashlib.sha256(k.encode()).hexdigest()}'")
    late = h.state(k)
    check(f'{how}: a minute later the visitor looks at the cart', late.get('state') == 'unknown' and late.get('cart_url', '').startswith(BASE), late)
    check(f'{how}: the key adds nothing more', h.add(pid, q, k).get('code') == 'busy' and h.lines().get(pid, 0) == now)

# ─── Who may ask ───
s = Visitor()
s.open(PLAIN)
q, P = s.quote(PLAIN)['quote'], PLAIN
bad = {
    'another secret': auth(P, secret='x'), 'another shop': auth(P, org='https://other.example'), 'another installation': auth(P, iid=INST1),
    'another store': auth(P, st='1'), 'the other store\'s own': auth(P, secret=SECRET1, iid=INST1, st='1', org=BASE1.rstrip('/')), 'another product': auth(SHOE), 'altered': auth(P)[:-3] + 'AAA', 'none': 'x',
}
r = {name: [s.open(P, authorization=t).get('code'), s.quote(P, authorization=t).get('code'), s.add(P, q, authorization=t).get('code')] for name, t in bad.items()}
check('authorization of anything else', all(x == ['not_allowed'] * 3 for x in r.values()), r)
check('authorization: old, from the future, and within the clocks\' difference', [s.quote(P, authorization=auth(P, now=time.time() + d)).get('code') for d in (-250, 130, -230, 110)] == ['expired', 'expired', None, None])
b = Visitor(base=BASE1)
theirs = auth(P, secret=SECRET1, iid=INST1, st='1', org=BASE1.rstrip('/'))
check('the other store with its own key', b.open(P, authorization=theirs).get('ok') and b.add(P, b.quote(P, authorization=theirs)['quote'], authorization=theirs).get('added') and b.lines() == {P: 1} and b.open(P).get('code') == 'not_allowed', b.open(P, authorization=theirs))
other_store = Visitor(base=BASE1)
other_store.s.cookies.set('OCSESSID', s.s.cookies.get('OCSESSID'))
check('a quote of one store in the other, same session', other_store.add(P, q, authorization=theirs, token=s.token).get('code') == 'session_changed' and s.rows() == [])
answers = {
    'foreign origin': post(s.s, {'op': 'open'}, {'Origin': 'https://evil.example', 'Sec-Fetch-Site': 'cross-site'}).status_code,
    'no origin': post(s.s, {'op': 'open'}, {'Origin': None, 'Sec-Fetch-Site': None}).status_code,
    'get': s.s.get(f'{BASE}index.php?route={ROUTE}').status_code,
    'form': post(s.s, {'op': 'open'}, {'Content-Type': 'application/x-www-form-urlencoded'}).status_code,
    'large': post(s.s, {'op': 'open', 'x': 'a' * 17000}).status_code,
}
check('the door', answers == {'foreign origin': 403, 'no origin': 403, 'get': 405, 'form': 400, 'large': 400}, answers)
r = s.s.post(f'{BASE}index.php?route={ROUTE}', data=json.dumps({'op': 'quote', 'authorization': auth(P), 'token': s.token, 'product_id': str(P), 'options': {}, 'quantity': 1}), headers={'Content-Type': 'application/json', 'Origin': BASE.rstrip('/')})
hd = {a.lower(): b for a, b in r.headers.items()}
check('headers: never cached, never for another site', r.json().get('ok') and hd.get('cache-control') == 'no-store, private' and hd.get('x-content-type-options') == 'nosniff' and hd.get('access-control-allow-origin', BASE.rstrip('/')) == BASE.rstrip('/'), hd)
part = q.split('.')
forged = b64(json.dumps({**json.loads(base64.urlsafe_b64decode(part[0] + '=' * (-len(part[0]) % 4))), 'a': '0.01', 't': '0.01'}).encode()) + '.' + part[1]
check('a price from the browser', s.add(P, forged).get('code') == 'expired' and s.rows() == [])

# ─── What else is in the shop's session and cart is not touched ───
orders = sql('SELECT COUNT(*) FROM oc_order')
c = Visitor()
sql("DELETE FROM oc_coupon WHERE coupon_id=901")
sql("SET sql_mode=''; INSERT INTO oc_coupon SET coupon_id=901, name='Half', code='half', type='P', discount=50, logged=0, shipping=0, total=0, date_start='2020-01-01', date_end='2099-01-01', uses_total=0, uses_customer=0, status=1, date_added=NOW()")
c.buy(P)
r = c.s.post(f'{BASE}index.php?route=extension/{"opencart/checkout/coupon.save" if MAJOR == 4 else "total/coupon/coupon"}{LANGUAGE}', data={'coupon': 'half'})
c.buy(THREES, quantity=3)
check('the visitor\'s own coupon and lines stay, no order ever', 'half' in c.page() and 'half' not in Visitor().page() and c.lines() == {P: 1, THREES: 3} and sql('SELECT COUNT(*) FROM oc_order') == orders, [r.text[:200], c.page()[-900:]])

# ─── Turned off, disconnected, in the middle ───
t = Visitor()
t.open(P)
k = str(uuid.uuid4())
t.add(P, t.quote(P)['quote'], k)
q = t.quote(P)['quote']


def stopped(name):
    r = [t.add(P, q).get('code'), t.quote(P).get('code'), t.open(P).get('code'), t.state(k).get('state')]
    check(f'{name} in the middle: nothing more, and what was added stays readable', r == ['not_allowed'] * 3 + ['done'] and t.lines() == {P: 1}, r)
    check(f'{name}: the page offers no cart', 'data-commerce-cart-url' not in product_page())


switch(False)
stopped('switched off')
switch(True, module_webyar_status='0')
stopped('the assistant paused')
switch(True)
record = sql("SELECT setting_id, HEX(value) FROM oc_setting WHERE `key`='module_webyar_conn' AND store_id=0").split('\t')
sql(f"UPDATE oc_setting SET value='{{}}' WHERE setting_id={record[0]}")
stopped('disconnected')
sql(f"UPDATE oc_setting SET value=UNHEX('{record[1]}') WHERE setting_id={record[0]}")
check('on again', t.add(P, q).get('added') and t.lines() == {P: 2})

# ─── What it costs and what is kept ───
rows = int(sql('SELECT COUNT(*) FROM oc_webyar_cart_key'))
check('keys: kept as hashes', rows > 5 and k not in sql('SELECT * FROM oc_webyar_cart_key'), rows)
sql('UPDATE oc_webyar_cart_key SET created_at=1')
t.add(P, t.quote(P)['quote'])
check('keys: a day later they are gone with the next add', int(sql('SELECT COUNT(*) FROM oc_webyar_cart_key')) == max(1, rows - 50 + 1), sql('SELECT COUNT(*) FROM oc_webyar_cart_key'))
log = open(os.path.join(SITE, 'system/storage/logs/error.log'), errors='replace').read() if os.path.exists(os.path.join(SITE, 'system/storage/logs/error.log')) else ''
broke = 'Web Yar: cart add unfinished: '
ours = [l for l in log.splitlines() if re.search(r'webyar', l, re.I) and broke not in l]
check('OpenCart\'s log has nothing about the extension', ours == [], ours[:3])
check('but that an addition broke, without the detail', log.count(broke) >= 3, log[-600:])

seed()
clear()
print(json.dumps({'passed': len(passed), 'failed': len(failures), 'failures': failures, 'checks': passed}, ensure_ascii=False, indent=1))
sys.exit(1 if failures else 0)
