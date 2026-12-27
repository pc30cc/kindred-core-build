#!/usr/bin/env python3
"""
TEST ONLY (run.sh test): the chat's cart against a real WooCommerce.

What was added is always read back from WooCommerce's own cart, in a separate
request with the visitor's cookies (`?test_cart=1`, shop-rules.php), never from
the answer of the endpoint under test. The authorization is signed here with
the test installation's secret, the way Web Yar's server signs it.
"""
import base64, hashlib, hmac, json, os, re, socket, subprocess, sys, threading, time, uuid
import requests

BASE, EDITION, SHOP, SOCK = sys.argv[1], sys.argv[2], json.load(open(sys.argv[3])), sys.argv[4]
HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(os.path.dirname(sys.argv[3]), 'site')
SECRET, INST = 'test-secret-woo-aaaaaaaaaaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111'
URL = f'{BASE}/?wc-ajax={EDITION}_cart'
BRAND = {'webyar': 'WebYar', 'respok': 'Respok'}[EDITION]  # the package's PHP namespace
passed, failures = [], []


def check(name, ok, seen=None):
    (passed if ok else failures).append(name if ok else f'{name}: {json.dumps(seen, ensure_ascii=False, default=str)[:400]}')


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()


def auth(pid, secret=SECRET, now=None, **change):
    iat = int(now or time.time())
    payload = {'v': 1, 'iid': INST, 'cid': 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'st': '', 'org': BASE, 'pid': str(pid),
               'iat': iat, 'exp': iat + 120, 'n': os.urandom(16).hex(), **change}
    body = b64(json.dumps(payload, separators=(',', ':')).encode())
    return body + '.' + b64(hmac.new(secret.encode(), ('shop-cart/1\n' + body).encode(), hashlib.sha256).digest())


def post(s, body, headers=None, timeout=30):
    return s.post(URL, data=json.dumps(body).encode(), timeout=timeout,
                  headers={'Content-Type': 'application/json', 'Origin': BASE, 'Sec-Fetch-Site': 'same-origin', **(headers or {})})


class Visitor:
    def __init__(self, login=None):
        self.s = requests.Session()
        if login:
            self.login(login)

    def login(self, name):
        self.s.get(f'{BASE}/wp-login.php')
        r = self.s.post(f'{BASE}/wp-login.php', data={'log': name, 'pwd': 'Test12345!', 'testcookie': 1}, allow_redirects=False)
        assert r.status_code == 302, r.status_code

    def logout(self):
        self.s.post(f'{BASE}/', params={'test_logout': 1})

    def open(self, pid, **k):
        r = post(self.s, {'op': 'open', 'authorization': k.pop('authorization', None) or auth(pid), 'product_id': str(pid)}, **k)
        a = r.json()
        self.token = a.get('token', getattr(self, 'token', ''))
        return a

    def quote(self, pid, options=None, quantity=1, **k):
        return post(self.s, {'op': 'quote', 'authorization': k.get('authorization') or auth(pid), 'token': k.get('token', self.token), 'product_id': str(pid),
                             'options': options or {}, 'quantity': quantity}).json()

    def add(self, pid, quote, key=None, **k):
        return post(self.s, {'op': 'add', 'authorization': k.get('authorization') or auth(pid), 'token': k.get('token', self.token), 'quote': quote,
                             'key': key or str(uuid.uuid4())}, timeout=k.get('timeout', 30)).json()

    def state(self, key):
        return post(self.s, {'op': 'state', 'token': self.token, 'key': key}).json()

    def cart(self):
        return self.s.get(f'{BASE}/', params={'test_cart': 1}).json()

    def lines(self):
        return {(l['product'], l['variation']): l['quantity'] for l in self.cart()['lines']}

    def buy(self, pid, options=None, quantity=1):
        self.open(pid)
        return self.add(pid, self.quote(pid, options, quantity)['quote'])


def php(code, *args):
    subprocess.run(['php', '-d', 'memory_limit=512M', f'{HERE}/seed.php', SITE, EDITION, BASE, 'eval'], input=code, text=True, check=True, stdout=subprocess.DEVNULL)


def said(code):
    return subprocess.run(['php', '-d', 'memory_limit=512M', f'{HERE}/seed.php', SITE, EDITION, BASE, 'eval'], input=code, text=True, check=True, capture_output=True).stdout


def shop(what):
    subprocess.run(['php', '-d', 'memory_limit=512M', f'{HERE}/seed.php', SITE, EDITION, BASE, what], check=True, stdout=subprocess.DEVNULL)


def sql(q):
    return subprocess.run(['mariadb', f'--socket={SOCK}', '-uroot', '-N', '-B', 'wc', '-e', q], check=True, text=True, capture_output=True).stdout.strip()


def fault(name):
    sql(f"REPLACE INTO wp_options (option_name, option_value, autoload) VALUES ('test_shop_fault', '{name}', 'no')")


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


SHOE, BLACK42 = SHOP['shoe'], {'attribute_pa_color': 'black', 'attribute_pa_size': '42'}
LINE = (SHOE, SHOP['shoes']['black42'])

# As `up` left it, so that the checks may run again.
sql("TRUNCATE wp_woocommerce_sessions; DELETE FROM wp_usermeta WHERE meta_key LIKE '\\_woocommerce\\_persistent\\_cart%'")
php(f"$p = wc_get_product({SHOP['plain']}); $p->set_regular_price('3.333'); $p->save(); update_option('woocommerce_stock_format', 'no_amount');")
fault('')

# ─── The product and its options ───
v = Visitor()
a = v.open(SHOE)
p = a.get('product', {})
check('open: a guest gets a session and a token', a.get('ok') and bool(v.token) and any(c.name.startswith('wp_woocommerce_session_') for c in v.s.cookies), a)
check('open: name as plain text', p.get('name') == 'Runner shoe & laces', p.get('name'))
check('open: options by attribute key and slug', [(o['id'], [x['id'] for x in o['values']]) for o in p.get('options', [])] == [('attribute_pa_color', ['black', 'white']), ('attribute_pa_size', ['41', '42', '43'])], p.get('options'))
check('open: a size only a switched-off variation has is not for sale', [x['available'] for x in p['options'][1]['values']] == [True, True, False], p['options'][1])
combos = {(c['values']['attribute_pa_color'], c['values']['attribute_pa_size']): c['available'] for c in p.get('combinations') or []}
check('open: every variation with its own stock', combos == {('black', '42'): True, ('black', '41'): False, ('white', '41'): True}, combos)
check('open: no price before a choice that decides it', p.get('price') is None, p.get('price'))
check('open: nothing is in the cart', v.cart()['count'] == 0)

# ─── Guest: black in 42 ───
q = v.quote(SHOE, BLACK42, 2)
check('quote: sale price with tax, by the shop', q.get('ok') and (q['unit_price']['amount'], q['total']['amount'], q['unit_price']['currency'], q['unit_price']['formatted']) == ('110.00', '220.00', 'USD', '$110.00'), q)
check('quote: the words of the choice', q.get('selection') == [{'name': 'Color', 'value': 'Black'}, {'name': 'Size', 'value': '42'}], q.get('selection'))
check('quote: the number left is not told where the shop does not', q.get('left') is None and q.get('stock') == 'in_stock', q)
key = str(uuid.uuid4())
a = v.add(SHOE, q['quote'], key)
c = v.cart()
check('add: guest, black 42, two of them in WooCommerce\'s cart', a.get('added') is True and a.get('cart_quantity') == 2 and v.lines() == {LINE: 2}, [a, c])
check('add: the line has the price that was confirmed', c['lines'][0]['unit'] == '110.00', c)
check('add: WooCommerce\'s own validation was asked with everything', 'black' in sql("SELECT option_value FROM wp_options WHERE option_name='test_shop_asked'"))
check('add: no notice waits on the next page', c['notices'] == [], c)
check('add: refresh is WooCommerce\'s, cart address the shop\'s', a.get('refresh') == {'kind': 'woocommerce'} and a.get('cart_url', '').startswith(BASE), a)
check('native: the shop\'s own form adds to the same line', (v.s.post(f'{BASE}/?p={SHOE}', data={'add-to-cart': SHOE, 'product_id': SHOE, 'variation_id': LINE[1], 'quantity': 1, **BLACK42}), v.lines())[1] == {LINE: 3}, v.lines())

# ─── The same key ───
again = v.add(SHOE, q['quote'], key)
check('same key again: the same answer, nothing added', again.get('added') is True and v.lines() == {LINE: 3}, [again, v.lines()])
other = v.quote(SHOE, BLACK42, 1)
check('same key, another quote: conflict', v.add(SHOE, other['quote'], key).get('code') == 'key_conflict' and v.lines() == {LINE: 3})
check('state: done, with the cart', (lambda s: s.get('state') == 'done' and s.get('cart_quantity') == 3)(v.state(key)))
late, q = str(uuid.uuid4()), v.quote(SHOE, BLACK42)['quote']
had = v.lines()
check('state: a key never used is none for good: an add that comes with it later adds nothing', v.state(late) == {'ok': True, 'state': 'none'} and v.add(SHOE, q, late).get('code') == 'key_conflict' and v.lines() == had and v.state(late) == {'ok': True, 'state': 'none'}, v.lines())
w = Visitor()
w.open(SHOE)
check('another visitor\'s key: none, and refused', w.state(key).get('state') == 'none' and w.add(SHOE, w.quote(SHOE, BLACK42)['quote'], key).get('code') == 'key_conflict' and w.lines() == {})
check('another visitor\'s quote', w.add(SHOE, other['quote']).get('code') == 'session_changed' and w.lines() == {})
check('another visitor\'s token', w.quote(SHOE, BLACK42, token=v.token).get('code') == 'session_changed')

# ─── Combinations ───
check('white in 42 does not exist', v.quote(SHOE, {'attribute_pa_color': 'white', 'attribute_pa_size': '42'}).get('code') == 'combination_unavailable')
check('black in 41 is sold out, though both are sold', v.quote(SHOE, {'attribute_pa_color': 'black', 'attribute_pa_size': '41'}).get('code') == 'out_of_stock')
check('a switched-off variation is not sold', v.quote(SHOE, {'attribute_pa_color': 'white', 'attribute_pa_size': '43'}).get('code') in ('combination_unavailable', 'options_invalid'))
check('a choice is missing', v.quote(SHOE, {'attribute_pa_color': 'black'}).get('code') == 'options_required')
check('a value of no kind', v.quote(SHOE, {'attribute_pa_color': 'green', 'attribute_pa_size': '42'}).get('code') == 'options_invalid')
check('an option of no kind', v.quote(SHOE, {**BLACK42, 'attribute_x': '1'}).get('code') == 'options_invalid')
check('a list where one is meant', v.quote(SHOE, {'attribute_pa_color': ['black'], 'attribute_pa_size': '42'}).get('code') == 'options_invalid')
m = Visitor()
a = m.open(SHOP['any'])
o = {x['name']: x for x in a['product']['options']}
check('"any" attribute: null in the combination, all values offered', [x['name'] for x in o['رنگ']['values']] == ['سبز', 'زرد تیره'] and list(a['product']['combinations'][0]['values'].values()).count(None) == 1, a)
pick = {o['رنگ']['id']: 'زرد تیره', o['Print']['id']: 'Cat & dog'}
a = m.add(SHOP['any'], m.quote(SHOP['any'], pick)['quote'])
check('"any" attribute: the visitor\'s own value is in the line', a.get('added') and 'زرد تیره' in m.cart()['lines'][0]['chosen'].values(), [a, m.cart()])
check('a print no variation has is not offered, and not sold', [x['name'] for x in o['Print']['values']] == ['Cat & dog'] and m.quote(SHOP['any'], {**pick, o['Print']['id']: 'None'}).get('code') == 'options_invalid', o)

# ─── Quantity and stock, with what is in the cart ───
check('more than the shop has left', (lambda r: r.get('code') == 'quantity_invalid' and r.get('maximum') == 2)(v.quote(SHOE, BLACK42, 3)), v.quote(SHOE, BLACK42, 3))
check('zero, and a fraction', v.quote(SHOE, BLACK42, 0).get('code') == 'quantity_invalid' and v.quote(SHOE, BLACK42, 1.5).get('code') == 'invalid_request')
n = Visitor()
n.open(SHOP['simple'])
check('the last ones', n.add(SHOP['simple'], n.quote(SHOP['simple'], quantity=4)['quote']).get('added') and n.quote(SHOP['simple']).get('code') == 'out_of_stock' and n.lines() == {(SHOP['simple'], 0): 4})
n.open(SHOP['threes'])
r = [n.quote(SHOP['threes'], quantity=i) for i in (1, 4, 6)]
check('a minimum and a step of the shop', [x.get('code') for x in r] == ['quantity_invalid', 'quantity_invalid', None] and r[0].get('minimum') == r[1].get('step') == 3 and n.open(SHOP['threes'])['product']['step'] == 3, r)
check('one per order', n.buy(SHOP['single']).get('added') and (lambda a: a.get('code') == 'already_in_cart' and a.get('cart_url', '').startswith(BASE))(n.quote(SHOP['single'])) and n.lines()[(SHOP['single'], 0)] == 1)
n.open(SHOP['back'])
check('backorder is said', n.quote(SHOP['back'], quantity=1).get('stock') == 'in_stock' and n.quote(SHOP['back'], quantity=3).get('stock') == 'backorder')
check('sold out', n.open(SHOP['soldout']).get('ok') and n.quote(SHOP['soldout']).get('code') == 'out_of_stock')
sql("UPDATE wp_options SET option_value='' WHERE option_name='woocommerce_stock_format'")
t = Visitor()
t.open(SHOP['simple'])
check('the number left, once the shop shows it', t.quote(SHOP['simple']).get('left') == 4, t.quote(SHOP['simple']))
sql("UPDATE wp_options SET option_value='no_amount' WHERE option_name='woocommerce_stock_format'")

# ─── What is not sold here, and prices that are not shown ───
codes = {k: Visitor().open(SHOP[k]).get('code') for k in ('external', 'grouped', 'draft', 'hidden', 'members', 'noprice')}
check('not sold from the chat', codes == {'external': 'unsupported_product', 'grouped': 'unsupported_product', 'draft': 'product_not_found', 'hidden': 'product_not_found', 'members': 'price_hidden', 'noprice': 'price_hidden'}, codes)
check('a variation by its own id', Visitor().open(LINE[1]).get('code') == 'product_not_found' and Visitor().open(99999).get('code') == 'product_not_found')
g = Visitor()
g.open(SHOP['plain'])
r = post(g.s, {'op': 'quote', 'authorization': auth(SHOP['members']), 'token': g.token, 'product_id': str(SHOP['members']), 'options': {}, 'quantity': 1})
check('hidden price: in no answer, no header, not on the page', r.json() == {'ok': False, 'code': 'price_hidden'} and not re.search('777|854', r.text + str(r.headers)), r.text)

# What the shop tells Web Yar of it, whoever's request it is told in: an administrator's save, a guest's visit.
for who in (1, 0):
    told = said(f"wp_set_current_user({who}); $r = '\\{BRAND}\\WooCommerce\\Commerce\\ProductReader'; echo wp_json_encode(array($r::to_canonical(wc_get_product({SHOP['members']})), $r::to_canonical(wc_get_product({SHOP['plain']})), $r::to_canonical(wc_get_product({SHOP['shoe']})), get_current_user_id()));")
    lamp, plain, shoe, still = json.loads(told)
    check(f'a hidden price does not leave the shop (user {who})', lamp['priceHidden'] is True and lamp['effectivePrice'] is None and not re.search('777|854', json.dumps(lamp)) and plain['priceHidden'] is False and plain['effectivePrice'] and still == who, told[:400])
    check(f'the range is of all variations (user {who})', shoe['priceHidden'] is False and shoe['priceRange']['min'] == shoe['effectivePrice'] and float(shoe['priceRange']['max']['amountMinor']) >= max(float(o['effectivePrice']['amountMinor']) for o in shoe['variants']), shoe['priceRange'])

# A card in the visitor's language: with a multilingual plugin (its hook is stood in for) the pen is the shoe in German.
own, de, fr = json.loads(said(f"add_filter('wpml_object_id', static function ($id, $type, $original, $code) {{ return 'de' === $code ? {SHOP['plain']} : null; }}, 10, 4); $r = '\\{BRAND}\\WooCommerce\\Commerce\\ProductReader'; $p = wc_get_product({SHOP['shoe']}); $own = $r::to_canonical($p); echo wp_json_encode(array($own, $r::in_language($own, $p, 'de'), $r::in_language($own, $p, 'fr')));"))
check('the name and the page are the translation\'s, everything else the product\'s that was asked for', de['title'] == 'Pen' and de['canonicalUrl'] not in ('', own['canonicalUrl']) and {**de, 'title': own['title'], 'canonicalUrl': own['canonicalUrl']} == own and fr == own, [own['title'], own['canonicalUrl'], de['title'], de['canonicalUrl']])

# ─── Signed-in customers, their own price ───
ali = Visitor('ali')
check('signed in: the price that guests do not see', ali.open(SHOP['members']).get('product', {}).get('price', {}).get('amount') == '854.70')
check('signed in: added to the customer\'s cart', ali.buy(SHOE, BLACK42).get('added') and ali.lines() == {LINE: 1} and ali.cart()['customer'] > 0, ali.cart())
bita = Visitor('bita')
bita.open(SHOE)
q = bita.quote(SHOE, BLACK42)
check('a group\'s own price', q['unit_price']['amount'] == '88.00' and bita.add(SHOE, q['quote']).get('added') and bita.cart()['lines'][0]['unit'] == '88.00', q)
check('it is in another browser of the same customer', Visitor('ali').lines() == {LINE: 1})

# ─── Logout, login, another customer in the same browser ───
x = Visitor('ali')
x.open(SHOP['plain'])
q, old = x.quote(SHOP['plain']), x.token
x.logout()
check('after logout', x.add(SHOP['plain'], q['quote']).get('code') == 'session_changed' and x.lines() == {}, x.lines())
x.login('bita')
check('after another customer signed in', x.add(SHOP['plain'], q['quote'], token=old).get('code') == 'session_changed' and (SHOP['plain'], 0) not in x.lines())
y = Visitor()
y.open(SHOP['plain'])
q, old = y.quote(SHOP['plain']), y.token
y.login('ali')
check('a guest who signs in starts again', y.add(SHOP['plain'], q['quote'], token=old).get('code') == 'session_changed' and y.open(SHOP['plain']).get('ok') and y.buy(SHOP['plain']).get('added'))

# ─── A price that changed ───
z = Visitor()
z.open(SHOP['plain'])
q = z.quote(SHOP['plain'], quantity=3)
shown = re.search(r'<p class="price">.*?</span>([\d.]+)', z.s.get(f"{BASE}/?p={SHOP['plain']}").text, re.S)
check('the price is the one the product\'s page shows, rounding included', shown and q['unit_price']['amount'] == shown.group(1) == '3.66' and q['total']['amount'] == '11.00', [q, shown and shown.group(0)])
php(f"$p = wc_get_product({SHOP['plain']}); $p->set_regular_price('5'); $p->save();")
k = str(uuid.uuid4())
r = z.add(SHOP['plain'], q['quote'], k)
check('price changed: nothing added, the new price is told', r.get('code') == 'price_changed' and r['quote']['unit_price']['amount'] == '5.50' and z.lines() == {}, r)
check('price changed: nothing of the key is kept, the new quote works', z.state(k).get('state') == 'none' and z.add(SHOP['plain'], r['quote']['quote']).get('added') and z.cart()['lines'][0]['unit'] == '5.50', z.cart())
q = z.quote(SHOP['plain'])
php(f"$p = wc_get_product({SHOP['plain']}); $p->set_stock_status('outofstock'); $p->save();")
check('sold out between the two', z.add(SHOP['plain'], q['quote']).get('code') == 'out_of_stock' and z.lines() == {(SHOP['plain'], 0): 3})
php(f"$p = wc_get_product({SHOP['plain']}); $p->set_stock_status('instock'); $p->set_regular_price('3'); $p->save();")
q = z.quote(SHOE, BLACK42)
php(f"wp_trash_post({LINE[1]});")
check('the combination went away', z.add(SHOE, q['quote']).get('code') == 'combination_unavailable' and LINE not in z.lines())
php(f"wp_untrash_post({LINE[1]}); wp_publish_post({LINE[1]}); wc_delete_product_transients({SHOE});")
r = z.buy(SHOP['dearer'])
check('a price only the cart raises is never confirmed', r.get('code') == 'unsupported_product' and z.lines() == {(SHOP['plain'], 0): 3}, [r, z.lines()])
fault('refuse')
r = z.buy(SHOP['plain'])
check('the shop\'s own rule says no', r.get('code') == 'failed' and z.lines() == {(SHOP['plain'], 0): 3} and z.cart()['notices'] == [], [r, z.cart()])
fault('')

# ─── Two at once ───
d = Visitor()
d.open(SHOP['plain'])
q, k = d.quote(SHOP['plain'])['quote'], str(uuid.uuid4())
r = together(*[lambda: d.add(SHOP['plain'], q, k)] * 5)
check('five clicks with one key: one added', d.lines() == {(SHOP['plain'], 0): 1} and all(x.get('added') or x.get('code') == 'busy' for x in r) and any(x.get('added') for x in r), [r, d.lines()])
e = Visitor()
e.open(SHOP['plain'])
qs = [e.quote(SHOP['plain'])['quote'], e.quote(SHOE, {'attribute_pa_color': 'white', 'attribute_pa_size': '41'})['quote'], e.quote(SHOP['threes'], quantity=3)['quote']]
r = together(lambda: e.add(SHOP['plain'], qs[0]), lambda: e.add(SHOE, qs[1]), lambda: e.add(SHOP['threes'], qs[2]))
check('three tabs at once: nobody\'s line is lost', all(x.get('added') for x in r) and sum(e.lines().values()) == 5 and len(e.lines()) == 3, [r, e.lines()])
f = Visitor()
f.open(SHOP['simple'])
q = f.quote(SHOP['simple'], quantity=3)['quote']
r = together(*[lambda: f.add(SHOP['simple'], q)] * 3)
check('three tabs for the last four: never more than there are', f.lines() == {(SHOP['simple'], 0): 3} and sorted(str(x.get('code')) for x in r) == ['None', 'quantity_invalid', 'quantity_invalid'], [r, f.lines()])

# ─── The answer is lost ───
h = Visitor()
h.open(SHOP['plain'])
for name, how in (('after', 'slow_after'), ('before', 'slow_before')):
    q, k, before = h.quote(SHOP['plain'])['quote'], str(uuid.uuid4()), h.lines().get((SHOP['plain'], 0), 0)
    fault(how)
    r = together(lambda: h.add(SHOP['plain'], q, k, timeout=0.8))[0]
    mid = h.state(k)
    fault('')
    time.sleep(2.5)
    end = h.state(k)
    check(f'cut {name} the write: lost, pending, then done', 'lost' in r and mid.get('state') == 'pending' and mid.get('cart_url', '').startswith(BASE) and end.get('state') == 'done', [r, mid, end])
    check(f'cut {name} the write: sent again, still one', h.add(SHOP['plain'], q, k).get('added') and h.lines()[(SHOP['plain'], 0)] == before + 1, h.lines())
for how, added in (('die_after', 1), ('die_before', 0), ('throw_inside', None)):
    q, k, before = h.quote(SHOP['plain'])['quote'], str(uuid.uuid4()), h.lines().get((SHOP['plain'], 0), 0)
    fault(how)
    r = together(lambda: h.add(SHOP['plain'], q, k))[0]
    fault('')
    first = h.state(k)
    now = h.lines()[(SHOP['plain'], 0)]
    check(f'{how}: never said to be added, never said not to be', not r.get('added') and r.get('code') in (None, 'busy') and first.get('state') == 'pending', [r, first])
    name = f'{EDITION}_cart_' + hashlib.sha256(k.encode()).hexdigest()
    sql(f"UPDATE wp_options SET option_value = REPLACE(option_value, CONCAT('\"t\":', SUBSTRING_INDEX(SUBSTRING_INDEX(option_value, '\"t\":', -1), ',', 1)), CONCAT('\"t\":', UNIX_TIMESTAMP() - 61)) WHERE option_name = '{name}'")
    late = h.state(k)
    check(f'{how}: a minute later the visitor looks at the cart', late.get('state') == 'unknown' and late.get('cart_url', '').startswith(BASE), late)
    r = h.add(SHOP['plain'], q, k)
    check(f'{how}: the key adds nothing more', r.get('code') == 'busy' and h.lines()[(SHOP['plain'], 0)] == now and (added is None or now == before + added), [r, now, before])

# ─── Who may ask ───
s = Visitor()
s.open(SHOP['plain'])
q = s.quote(SHOP['plain'])['quote']
P = SHOP['plain']
bad = {
    'another secret': auth(P, secret='x'), 'another shop': auth(P, org='https://other.example'), 'another installation': auth(P, iid='22222222-2222-4222-8222-222222222222'),
    'another store': auth(P, st='1'), 'another product': auth(SHOE), 'altered': auth(P)[:-3] + 'AAA', 'none': 'x',
}
r = {name: [s.open(P, authorization=t).get('code'), s.quote(P, authorization=t).get('code'), s.add(P, q, authorization=t).get('code')] for name, t in bad.items()}
check('authorization of anything else', all(x == ['not_allowed'] * 3 for x in r.values()), r)
check('authorization: old, from the future, and within the clocks\' difference', [s.quote(P, authorization=auth(P, now=time.time() + d)).get('code') for d in (-250, 130, -230, 110)] == ['expired', 'expired', None, None])
answers = {
    'foreign origin': post(s.s, {'op': 'open'}, {'Origin': 'https://evil.example', 'Sec-Fetch-Site': 'cross-site'}).status_code,
    'no origin': post(s.s, {'op': 'open'}, {'Origin': None, 'Sec-Fetch-Site': None}).status_code,
    'get': s.s.get(URL).status_code,
    'form': post(s.s, {'op': 'open'}, {'Content-Type': 'application/x-www-form-urlencoded'}).status_code,
    'large': post(s.s, {'op': 'open', 'x': 'a' * 17000}).status_code,
}
check('the door', answers == {'foreign origin': 403, 'no origin': 403, 'get': 405, 'form': 400, 'large': 400}, answers)
r = post(s.s, {'op': 'quote', 'authorization': auth(P), 'token': s.token, 'product_id': str(P), 'options': {}, 'quantity': 1})
hd = {a.lower(): b for a, b in r.headers.items()}
check('headers: never cached, never for another site', hd.get('cache-control') == 'no-store, private' and hd.get('x-content-type-options') == 'nosniff' and not any(x.startswith('access-control') for x in hd), hd)
forged = q.split('.')[0]
forged = b64(json.dumps({**json.loads(base64.urlsafe_b64decode(forged + '=' * (-len(forged) % 4))), 'a': '0.01', 't': '0.01'}).encode()) + '.' + q.split('.')[1]
check('a price from the browser', s.add(P, forged).get('code') == 'expired' and s.lines() == {})
check('nobody added anything on the way', s.lines() == {}, s.lines())

# ─── Coupons and other lines are not touched ───
c = Visitor()
c.buy(P)
c.s.post(f'{BASE}/cart/', data={'coupon_code': 'half', 'apply_coupon': 'Apply'})
c.buy(SHOP['threes'], quantity=3)
check('the visitor\'s own coupon and lines stay, no order ever', c.cart()['coupons'] == ['half'] and Visitor().cart()['coupons'] == [] and c.cart()['orders'] == 0 and c.lines() == {(P, 0): 1, (SHOP['threes'], 0): 3}, c.cart())

# ─── Turned off, disconnected, in the middle ───
t = Visitor()
t.open(P)
k = str(uuid.uuid4())
t.add(P, t.quote(P)['quote'], k)
q = t.quote(P)['quote']
page = lambda: requests.get(f'{BASE}/?p={P}').text
check('page: the address and the product', 'data-commerce-cart-url' in page() and f"'data-commerce-product', \"{P}\"" in page() and 'data-commerce-product' not in requests.get(f'{BASE}/').text)
for off, on, product_told in (('switch-off', 'switch-on', True), ('disconnect', 'connect', False)):
    shop(off)
    r = [t.add(P, q).get('code'), t.quote(P).get('code'), t.open(P).get('code'), t.state(k).get('state')]
    check(f'{off} in the middle: nothing more, and what was added stays readable', r == ['not_allowed'] * 3 + ['done'] and t.lines() == {(P, 0): 1}, r)
    html = page()
    check(f'{off}: the page offers no cart', 'data-commerce-cart-url' not in html and ('data-commerce-product' in html) == product_told)
    shop(on)
check('on again', t.add(P, q).get('added') and t.lines() == {(P, 0): 2})

# ─── What is kept ───
rows = sql(f"SELECT COUNT(*), SUM(autoload IN ('yes','on','auto','auto-on')) FROM wp_options WHERE option_name LIKE '{EDITION}\\_cart\\_%'").split()
check('keys: kept, never autoloaded', int(rows[0]) > 5 and rows[1] == '0', rows)
sql(f"UPDATE wp_options SET option_value = REPLACE(option_value, '\"t\":', '\"t\":1,\"z\":') WHERE option_name LIKE '{EDITION}\\_cart\\_%'")
t.add(P, t.quote(P)['quote'])
check('keys: a day later they are gone with the next add', int(rows[0]) - int(sql(f"SELECT COUNT(*) FROM wp_options WHERE option_name LIKE '{EDITION}\\_cart\\_%'")) >= min(50, int(rows[0])) - 1)
log = open(os.path.join(os.path.dirname(sys.argv[3]), 'debug.log'), errors='replace').read()
ours = [l for l in log.splitlines() if f'plugins/{EDITION}-woocommerce' in l or re.search(r'Fatal|Uncaught', l) and 'a broken plugin' not in l]
check('PHP says nothing about the plugin', ours == [], ours[:3])
php("define('WP_UNINSTALL_PLUGIN', 'x'); require WP_PLUGIN_DIR . '/" + EDITION + "-woocommerce/uninstall.php';")
check('uninstalled: nothing of it is left', sql(f"SELECT COUNT(*) FROM wp_options WHERE option_name LIKE '{EDITION}\\_%'") == '0', sql(f"SELECT option_name FROM wp_options WHERE option_name LIKE '{EDITION}\\_%'"))
shop('connect')
php(f"update_option('{EDITION}_wc_settings', array('app_url'=>'https://app.example.test','api_url'=>'https://api.example.test','auto_widget'=>true,'cart'=>true));")

print(json.dumps({'passed': len(passed), 'failed': len(failures), 'failures': failures, 'checks': passed}, ensure_ascii=False, indent=1))
sys.exit(1 if failures else 0)
