<?php
namespace WebYar\WooCommerce\Cart;

use WebYar\WooCommerce\Commerce\ProductReader;
use WebYar\WooCommerce\Support\Logger;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * The visitor's own WooCommerce cart, for the chat on this store's pages.
 *
 * Everything about a product is WooCommerce's answer for THIS visitor at this
 * moment: the exact variation, its price with the shop's tax display, its
 * stock with what the cart already holds. Nothing is taken from the browser
 * but the choice and the quantity, and nothing is written but one line of the
 * cart: no order, no coupon, no other line.
 */
final class StoreCart {

	private const QUOTE_LIFE       = 600;
	private const LOCK_WAIT        = 5;
	private const MAX_QUANTITY     = 9999;
	private const MAX_OPTIONS      = 20;
	private const MAX_VALUES       = 200;
	private const MAX_COMBINATIONS = 100;

	/** `woocommerce…`: WooCommerce ties a guest's nonce to the guest's session only for its own actions. */
	private const NONCE = 'woocommerce_webyar_cart';

	/** From the store's own add to the saved session: a failure in between leaves the outcome open. */
	private bool $writing = false;

	// ─── The four operations ───

	/** @return array<string,mixed> */
	public function open( int $product_id ): array {
		$product = $this->product( $product_id );
		if ( is_string( $product ) ) {
			return self::refuse( $product );
		}
		$shown = $this->describe( $product );
		if ( is_string( $shown ) ) {
			return self::refuse( $shown );
		}
		// A visitor who has put nothing in the cart yet has no session: the
		// token is of the one this answer's cookie carries.
		WC()->session->set_customer_session_cookie( true );
		return array( 'ok' => true, 'token' => $this->token(), 'product' => $shown, 'cart_url' => wc_get_cart_url() );
	}

	/**
	 * @param array<int|string,mixed> $options
	 * @return array<string,mixed>
	 */
	public function quote( string $token, int $product_id, array $options, int $quantity ): array {
		return $this->token_holds( $token ) ? $this->price( $product_id, $options, $quantity ) : self::refuse( 'session_changed' );
	}

	/**
	 * @param array<string,mixed> $quote read_quote() of $signed
	 * @return array<string,mixed>
	 */
	public function add( string $token, string $signed, array $quote, string $key ): array {
		if ( ! self::is_key( $key ) ) {
			return self::refuse( 'invalid_request' );
		}
		$session = $this->visitor();
		if ( ! $this->token_holds( $token ) || ! hash_equals( (string) $quote['s'], self::sign( 'session', $session ) ) ) {
			return self::refuse( 'session_changed' );
		}
		$known = CartLedger::read( $key, $session );
		if ( null === $known ) {
			if ( time() > (int) $quote['x'] ) {
				return self::refuse( 'expired' );
			}
			if ( ! CartLedger::claim( $key, $session, $signed ) ) {
				$known = CartLedger::read( $key, $session );
				if ( null === $known ) {
					return self::refuse( 'busy' ); // the other one was refused just now
				}
			}
		}
		if ( null !== $known ) {
			if ( in_array( $known['state'], array( 'other', 'withdrawn' ), true ) || ! CartLedger::same_quote( $known, $signed ) ) {
				return self::refuse( 'key_conflict' );
			}
			return 'done' === $known['state'] ? array( 'ok' => true, 'added' => true ) + $this->shown_cart() : self::refuse( 'busy' );
		}

		if ( ! $this->lock( $session ) ) {
			CartLedger::release( $key );
			return self::refuse( 'busy' );
		}
		try {
			$answer = $this->add_once( $quote );
			if ( $answer['ok'] ) {
				CartLedger::done( $key, $session, $signed );
			} else {
				CartLedger::release( $key );
			}
			return $answer;
		} catch ( \Throwable $e ) {
			if ( ! $this->writing ) {
				CartLedger::release( $key );
				throw $e;
			}
			// Something broke once the cart was being changed, and WooCommerce
			// saves what it holds when the request ends: whether it was added
			// is not known here. The key stays taken, so it cannot add twice.
			Logger::error( 'cart add unfinished', array( 'error' => get_class( $e ) ) );
			return self::refuse( 'busy' );
		} finally {
			$this->unlock( $session );
		}
	}

	/**
	 * What became of a key. `none` is final: a key nobody used is withdrawn
	 * first, so an `add` still on its way with it adds nothing.
	 *
	 * @return array<string,mixed>
	 */
	public function state( string $token, string $key ): array {
		if ( ! self::is_key( $key ) ) {
			return self::refuse( 'invalid_request' );
		}
		if ( ! $this->token_holds( $token ) ) {
			return self::refuse( 'session_changed' );
		}
		$known = CartLedger::read( $key, $this->visitor() );
		if ( null === $known ) {
			CartLedger::withdraw( $key, $this->visitor() );
			$known = CartLedger::read( $key, $this->visitor() );
		}
		// (Still nothing: an `add` was refused this very moment, or the row could not be written. Asked again.)
		$state = null === $known ? 'pending' : ( in_array( $known['state'], array( 'other', 'withdrawn' ), true ) ? 'none' : $known['state'] );
		$said  = array( 'ok' => true, 'state' => $state );
		if ( 'done' === $state ) {
			return $said + $this->shown_cart();
		}
		return 'none' === $state ? $said : $said + array( 'cart_url' => wc_get_cart_url() );
	}

	// ─── The product, as this visitor may see it ───

	/** @return \WC_Product|string the product, or why it cannot be sold here */
	private function product( int $product_id ) {
		$product = wc_get_product( $product_id );
		if ( ! $product instanceof \WC_Product || $product->is_type( 'variation' ) || ! ProductReader::is_public( $product )
			|| ! apply_filters( 'woocommerce_product_is_visible', true, $product_id ) ) {
			return 'product_not_found';
		}
		// A simple product that a shop's own plugin made more of (fields to
		// fill in) says so by not being sold from a list.
		if ( ! in_array( $product->get_type(), array( 'simple', 'variable' ), true ) || ( $product->is_type( 'simple' ) && $product->is_in_stock() && $product->is_purchasable() && ! $product->supports( 'ajax_add_to_cart' ) ) ) {
			return 'unsupported_product';
		}
		if ( ! ProductReader::price_is_shown( $product ) ) {
			return 'price_hidden';
		}
		return $product->is_purchasable() ? $product : 'product_not_found';
	}

	/** @return array<string,mixed>|string CartProduct, or why not */
	private function describe( \WC_Product $product ) {
		$price        = $this->money( wc_get_price_to_display( $product ) );
		$options      = array();
		$combinations = array();
		if ( $product->is_type( 'variable' ) ) {
			$options = $this->options( $product );
			$values  = array_sum( array_map( static function ( $option ) { return count( $option['values'] ); }, $options ) );
			if ( ! $options || count( $options ) > self::MAX_OPTIONS || $values > self::MAX_VALUES ) {
				return 'unsupported_product';
			}
			$lowest       = (string) $product->get_variation_price( 'min', true );
			$price        = $lowest === (string) $product->get_variation_price( 'max', true ) ? $this->money( $lowest ) : null;
			$combinations = $this->combinations( $product );
			if ( null !== $combinations ) {
				foreach ( $options as &$option ) {
					foreach ( $option['values'] as &$value ) {
						$value['available'] = $this->sold_in( $combinations, $option['id'], $value['id'] );
					}
					unset( $value );
				}
				unset( $option );
			}
		}
		$limits = $this->limits( $product );
		$image  = $product->get_image_id() ? wp_get_attachment_image_url( $product->get_image_id(), 'medium' ) : false;
		return array(
			'id'           => (string) $product->get_id(),
			'name'         => self::plain( $product->get_name() ),
			'image'        => $image ? $image : null,
			'url'          => (string) get_permalink( $product->get_id() ),
			'options'      => $options,
			'combinations' => $combinations,
			'minimum'      => $limits['min'],
			'maximum'      => $limits['max'],
			'step'         => $limits['step'],
			'price'        => $price,
		);
	}

	/** @return array<int,array<string,mixed>> CartOption[]: an option is a variation attribute, its values' ids are what WooCommerce matches on */
	private function options( \WC_Product_Variable $product ): array {
		$options = array();
		foreach ( $product->get_variation_attributes() as $name => $slugs ) {
			$slugs  = array_map( 'strval', array_values( (array) $slugs ) );
			$values = array();
			if ( taxonomy_exists( $name ) ) {
				// In the shop's own order, by the names it gave them.
				foreach ( wc_get_product_terms( $product->get_id(), $name, array( 'fields' => 'all' ) ) as $term ) {
					if ( in_array( (string) $term->slug, $slugs, true ) ) {
						$values[ (string) $term->slug ] = apply_filters( 'woocommerce_variation_option_name', $term->name, $term, $name, $product );
					}
				}
			} else {
				foreach ( $slugs as $slug ) {
					$values[ $slug ] = apply_filters( 'woocommerce_variation_option_name', $slug, null, $name, $product );
				}
			}
			$list = array();
			foreach ( $values as $id => $label ) {
				$list[] = array( 'id' => (string) $id, 'name' => self::plain( (string) $label ), 'price_delta' => null, 'available' => true );
			}
			$options[] = array(
				'id'       => 'attribute_' . sanitize_title( $name ),
				'name'     => self::plain( wc_attribute_label( $name, $product ) ),
				'type'     => 'choice',
				'required' => true,
				'values'   => $list,
			);
		}
		return $options;
	}

	/** @return array<int,array{values:array<string,?string>,available:bool}>|null null when there are too many to list */
	private function combinations( \WC_Product_Variable $product ): ?array {
		$children = $product->get_children();
		if ( count( $children ) > self::MAX_COMBINATIONS ) {
			return null;
		}
		$list = array();
		foreach ( $children as $id ) {
			$variation = wc_get_product( $id );
			if ( ! $variation instanceof \WC_Product_Variation || 'publish' !== $variation->get_status() ) {
				continue;
			}
			$values = array();
			foreach ( $variation->get_variation_attributes() as $name => $value ) {
				$values[ $name ] = '' === (string) $value ? null : (string) $value;
			}
			$list[] = array( 'values' => $values, 'available' => $this->is_sold( $variation ) );
		}
		return $list;
	}

	private function is_sold( \WC_Product $product ): bool {
		return $product->is_purchasable() && $product->is_in_stock() && ProductReader::price_is_shown( $product );
	}

	private function sold_in( array $combinations, string $option, string $value ): bool {
		foreach ( $combinations as $one ) {
			$wanted = $one['values'][ $option ] ?? null;
			if ( $one['available'] && ( null === $wanted || $wanted === $value ) ) {
				return true;
			}
		}
		return false;
	}

	/** The quantity box of the product page: its smallest, its largest (null: none) and its step. */
	private function limits( \WC_Product $product ): array {
		$min  = apply_filters( 'woocommerce_quantity_input_min', $product->get_min_purchase_quantity(), $product );
		$max  = apply_filters( 'woocommerce_quantity_input_max', $product->get_max_purchase_quantity(), $product );
		$box  = (array) apply_filters( 'woocommerce_quantity_input_args', array( 'min_value' => $min, 'max_value' => $max, 'step' => apply_filters( 'woocommerce_quantity_input_step', 1, $product ) ), $product );
		$low  = max( 1, (int) ceil( (float) ( $box['min_value'] ?? 1 ) ) );
		$high = (float) ( is_numeric( $box['max_value'] ?? '' ) ? $box['max_value'] : -1 );
		$step = is_numeric( $box['step'] ?? '' ) ? (float) $box['step'] : 1.0;
		return array(
			'min'  => $low,
			// (Zero is "no more": the stock says so in its own words.)
			'max'  => $high > 0 ? min( self::MAX_QUANTITY, (int) floor( $high ) ) : null,
			'step' => $step > 1 ? (int) $step : 1,
		);
	}

	// ─── A price for one choice ───

	/**
	 * @param array<int|string,mixed> $options
	 * @return array<string,mixed> CartQuote, or a refusal
	 */
	private function price( int $product_id, array $options, int $quantity ): array {
		$product = $this->product( $product_id );
		if ( is_string( $product ) ) {
			return self::refuse( $product );
		}
		$chosen = $this->choose( $product, $options );
		if ( is_string( $chosen ) ) {
			return self::refuse( $chosen );
		}
		$item = $chosen['item'];
		if ( ! $item->is_in_stock() ) {
			return self::refuse( 'out_of_stock' );
		}
		$limits = $this->limits( $item );
		$bounds = array( 'minimum' => $limits['min'], 'step' => $limits['step'] ) + ( null === $limits['max'] ? array() : array( 'maximum' => $limits['max'] ) );
		if ( $quantity < $limits['min'] || $quantity > ( $limits['max'] ?? self::MAX_QUANTITY ) || 0 !== ( $quantity - $limits['min'] ) % $limits['step']
			// A shop's rule that turns this quantity into another one.
			|| (float) apply_filters( 'woocommerce_add_to_cart_quantity', $quantity, $product_id ) !== (float) $quantity ) {
			return self::refuse( 'quantity_invalid', $bounds );
		}
		$held = $this->held( $product_id, $item );
		if ( $item->is_sold_individually() && $held['line'] > 0 ) {
			return self::refuse( 'already_in_cart', array( 'cart_url' => wc_get_cart_url() ) ); // one per order
		}
		if ( ! $item->has_enough_stock( $held['stock'] + $quantity ) ) {
			$rest = (int) floor( (float) $item->get_stock_quantity() - $held['stock'] );
			return $rest < $limits['min'] ? self::refuse( 'out_of_stock' ) : self::refuse( 'quantity_invalid', array( 'maximum' => $rest ) + $bounds );
		}

		$unit  = $this->money( wc_get_price_to_display( $item ) );
		$total = $this->money( wc_get_price_to_display( $item, array( 'qty' => $quantity ) ) );
		$body  = array(
			'p' => (string) $product_id,
			'o' => (object) $chosen['options'],
			'q' => $quantity,
			'a' => $unit['amount'],
			't' => $total['amount'],
			'c' => $unit['currency'],
			's' => self::sign( 'session', $this->visitor() ),
			'x' => time() + self::QUOTE_LIFE,
			'n' => wp_generate_password( 12, false ),
		);
		$body = CartAuthorization::encode( (string) wp_json_encode( $body ) );
		return array(
			'ok'         => true,
			'quote'      => $body . '.' . self::sign( 'quote', $body ),
			'selection'  => $chosen['selection'],
			'quantity'   => $quantity,
			'unit_price' => $unit,
			'total'      => $total,
			'stock'      => $item->is_on_backorder( $held['stock'] + $quantity ) ? 'backorder' : 'in_stock',
			'left'       => $this->left( $item ),
		);
	}

	/**
	 * The exact thing to sell: the product, or the one variation WooCommerce
	 * itself matches to these values.
	 *
	 * @param array<int|string,mixed> $options
	 * @return array{item:\WC_Product,options:array<string,string>,selection:array<int,array{name:string,value:string}>}|string
	 */
	private function choose( \WC_Product $product, array $options ) {
		if ( ! $product->is_type( 'variable' ) ) {
			return $options ? 'options_invalid' : array( 'item' => $product, 'options' => array(), 'selection' => array() );
		}
		$values    = array();
		$selection = array();
		foreach ( $this->options( $product ) as $option ) {
			$value = $options[ $option['id'] ] ?? '';
			unset( $options[ $option['id'] ] );
			if ( '' === $value ) {
				return 'options_required';
			}
			$named = is_string( $value ) ? array_values( array_filter( $option['values'], static function ( $one ) use ( $value ) { return $one['id'] === $value; } ) ) : array();
			if ( ! $named ) {
				return 'options_invalid';
			}
			$values[ $option['id'] ] = $value;
			$selection[]             = array( 'name' => $option['name'], 'value' => $named[0]['name'] );
		}
		if ( $options || ! $values ) {
			return 'options_invalid';
		}
		$id   = (int) \WC_Data_Store::load( 'product' )->find_matching_product_variation( $product, $values );
		$item = $id ? wc_get_product( $id ) : null;
		if ( ! $item instanceof \WC_Product_Variation || 'publish' !== $item->get_status() || $item->get_parent_id() !== $product->get_id() || '' === (string) $item->get_price() || ! $item->is_purchasable() ) {
			return 'combination_unavailable';
		}
		return ProductReader::price_is_shown( $item ) ? array( 'item' => $item, 'options' => $values, 'selection' => $selection ) : 'price_hidden';
	}

	/** What the cart holds of it already: of its stock (another variation may share it), and of the thing itself. */
	private function held( int $product_id, \WC_Product $item ): array {
		$line = 0;
		foreach ( WC()->cart->get_cart() as $one ) {
			if ( (int) $one['product_id'] === $product_id && (int) $one['variation_id'] === ( $item->is_type( 'variation' ) ? $item->get_id() : 0 ) ) {
				$line += (float) $one['quantity'];
			}
		}
		$stock = $item->managing_stock() ? (float) ( WC()->cart->get_cart_item_quantities()[ $item->get_stock_managed_by_id() ] ?? 0 ) : 0.0;
		return array( 'line' => $line, 'stock' => $stock );
	}

	/** The number left, only where the product page tells it. */
	private function left( \WC_Product $item ): ?int {
		$stock = $item->managing_stock() ? $item->get_stock_quantity() : null;
		if ( null === $stock || $stock <= 0 ) {
			return null;
		}
		$said = self::plain( (string) ( $item->get_availability()['availability'] ?? '' ) );
		$as   = self::plain( (string) wc_format_stock_quantity_for_display( $stock, $item ) );
		return '' !== $as && preg_match( '/(?:^|\P{Nd})' . preg_quote( $as, '/' ) . '(?:\P{Nd}|$)/u', $said ) ? (int) $stock : null;
	}

	// ─── The one write ───

	/**
	 * Under the session's lock, on the cart as it is stored now.
	 *
	 * @param array<string,mixed> $quote
	 * @return array<string,mixed>
	 */
	private function add_once( array $quote ): array {
		$this->reload();
		$now = $this->price( (int) $quote['p'], (array) $quote['o'], (int) $quote['q'] );
		if ( ! $now['ok'] ) {
			return $now;
		}
		if ( $now['unit_price']['amount'] !== $quote['a'] || $now['total']['amount'] !== $quote['t'] || $now['unit_price']['currency'] !== $quote['c'] ) {
			unset( $now['ok'] );
			return self::refuse( 'price_changed', array( 'quote' => $now ) );
		}

		$product_id = (int) $quote['p'];
		$quantity   = (int) $quote['q'];
		$chosen     = $this->choose( wc_get_product( $product_id ), (array) $quote['o'] );
		$variation  = $chosen['item']->is_type( 'variation' ) ? $chosen['item']->get_id() : 0;
		$notices    = wc_get_notices();
		$before     = WC()->cart->get_cart();
		// The shop's own rules, asked as its product page asks them.
		$allowed = $variation
			? apply_filters( 'woocommerce_add_to_cart_validation', true, $product_id, $quantity, $variation, $chosen['options'] )
			: apply_filters( 'woocommerce_add_to_cart_validation', true, $product_id, $quantity );
		$this->writing = (bool) $allowed;
		$line          = $allowed ? WC()->cart->add_to_cart( $product_id, $quantity, $variation, $chosen['options'] ) : false;
		wc_set_notices( $notices ); // said in the chat, not on the next page
		if ( ! $line ) {
			$this->writing = false;
			WC()->session->save_data();
			return self::refuse( 'failed' );
		}

		// A shop may price a line only once it is in the cart. Never above
		// what the visitor confirmed: then the line goes back, and the
		// product's own page is where it is sold.
		$held   = WC()->cart->get_cart()[ $line ] ?? null;
		$wanted = $quantity + (int) ( $before[ $line ]['quantity'] ?? 0 );
		if ( $held && (float) wc_get_price_to_display( $held['data'] ) - (float) $quote['a'] > 0.5 / pow( 10, wc_get_price_decimals() ) ) {
			if ( isset( $before[ $line ] ) ) {
				WC()->cart->set_quantity( $line, $before[ $line ]['quantity'], true );
			} else {
				WC()->cart->remove_cart_item( $line );
				$removed = WC()->cart->get_removed_cart_contents();
				unset( $removed[ $line ] );
				WC()->cart->set_removed_cart_contents( $removed );
				WC()->cart->calculate_totals();
			}
			WC()->session->save_data();
			return self::refuse( 'unsupported_product' );
		}

		WC()->session->save_data();
		// Added is what the store's own table says, not what this request believes.
		$stored = maybe_unserialize( $this->stored()['cart'] ?? '' );
		if ( ! is_array( $stored ) || (int) ( $stored[ $line ]['quantity'] ?? 0 ) !== $wanted ) {
			throw new \RuntimeException( 'the cart was not saved' );
		}
		return array( 'ok' => true, 'added' => true ) + $this->shown_cart();
	}

	/** @return array{cart_quantity:int,cart_url:string,refresh:array{kind:string}} CartDone */
	private function shown_cart(): array {
		return array(
			'cart_quantity' => (int) WC()->cart->get_cart_contents_count(),
			'cart_url'      => wc_get_cart_url(),
			'refresh'       => array( 'kind' => 'woocommerce' ),
		);
	}

	/** Another tab may have written since this request began: WooCommerce saves a session whole, so a copy read before the lock would undo it. */
	private function reload(): void {
		$stored = $this->stored();
		foreach ( array( 'cart', 'cart_totals', 'applied_coupons', 'coupon_discount_totals', 'coupon_discount_tax_totals', 'removed_cart_contents', 'wc_notices' ) as $name ) {
			if ( isset( $stored[ $name ] ) ) {
				WC()->session->set( $name, maybe_unserialize( $stored[ $name ] ) );
			} else {
				WC()->session->__unset( $name );
			}
		}
		WC()->cart->set_cart_contents( array() );
		WC()->cart->get_cart_from_session();
	}

	/** @return array<string,mixed> the visitor's session row, past the object cache */
	private function stored(): array {
		$id = WC()->session->get_customer_id();
		if ( defined( 'WC_SESSION_CACHE_GROUP' ) ) {
			wp_cache_delete( \WC_Cache_Helper::get_cache_prefix( WC_SESSION_CACHE_GROUP ) . $id, WC_SESSION_CACHE_GROUP );
		}
		return (array) WC()->session->get_session( $id, array() );
	}

	/** Two tabs, one cart: one at a time. */
	private function lock( string $session ): bool {
		global $wpdb;
		return 1 === (int) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, %d)', self::lock_name( $session ), self::LOCK_WAIT ) ); // phpcs:ignore WordPress.DB
	}

	private function unlock( string $session ): void {
		global $wpdb;
		$wpdb->query( $wpdb->prepare( 'DO RELEASE_LOCK(%s)', self::lock_name( $session ) ) ); // phpcs:ignore WordPress.DB
	}

	/** A lock is the whole database server's: named by this site's salt too. */
	private static function lock_name( string $session ): string {
		return substr( 'webyar_cart_' . hash( 'sha256', self::sign( 'lock', $session ) ), 0, 60 );
	}

	// ─── Whose cart it is ───

	private function visitor(): string {
		return WC()->session->get_customer_id() . '|' . get_current_user_id();
	}

	/** WordPress's own CSRF token, tied to this store session and this customer. */
	private function token(): string {
		$nonce = wp_create_nonce( self::NONCE );
		return $nonce . '.' . self::sign( 'token', $nonce . '|' . $this->visitor() );
	}

	private function token_holds( string $token ): bool {
		$parts = explode( '.', $token );
		return 2 === count( $parts ) && WC()->session->has_session()
			&& hash_equals( self::sign( 'token', $parts[0] . '|' . $this->visitor() ), $parts[1] )
			&& false !== wp_verify_nonce( $parts[0], self::NONCE );
	}

	/** @return array<string,mixed>|null what this store signed, or null */
	public function read_quote( string $signed ): ?array {
		$parts = explode( '.', $signed );
		if ( 2 !== count( $parts ) || ! hash_equals( self::sign( 'quote', $parts[0] ), $parts[1] ) ) {
			return null;
		}
		$quote = json_decode( CartAuthorization::decode( $parts[0] ), true );
		return is_array( $quote ) ? $quote : null;
	}

	/** By a key only this site has: its salts. */
	private static function sign( string $purpose, string $text ): string {
		return CartAuthorization::encode( hash_hmac( 'sha256', "webyar-cart-$purpose\n" . $text, wp_salt( 'auth' ), true ) );
	}

	private static function is_key( string $key ): bool {
		return 1 === preg_match( '/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iD', $key );
	}

	// ─── Words ───

	/** @param mixed $amount */
	private function money( $amount ): array {
		return array(
			'amount'    => (string) wc_format_decimal( $amount, wc_get_price_decimals() ),
			'currency'  => get_woocommerce_currency(),
			'formatted' => self::plain( wc_price( $amount ) ),
		);
	}

	private static function plain( string $html ): string {
		return trim( (string) preg_replace( '/\s+/u', ' ', html_entity_decode( wp_strip_all_tags( $html ), ENT_QUOTES | ENT_HTML5, 'UTF-8' ) ) );
	}

	private static function refuse( string $code, array $more = array() ): array {
		return CartEndpoint::refuse( $code, $more );
	}
}
