<?php
/**
 * TEST ONLY (run.sh), a must-use plugin: what other plugins of a real shop do
 * to a price or a rule, two ways to break a request, and the store's own cart
 * read back in a request of its own.
 */

/** Wholesale customers pay 80 %. */
function test_shop_wholesale( $price ) {
	return '' !== $price && in_array( 'wholesale', (array) wp_get_current_user()->roles, true ) ? (string) ( (float) $price * 0.8 ) : $price;
}
add_filter( 'woocommerce_product_get_price', 'test_shop_wholesale' );
add_filter( 'woocommerce_product_variation_get_price', 'test_shop_wholesale' );

/** A price only customers see, as such plugins do it: a text of their own, with a phone number in it. */
add_filter( 'woocommerce_get_price_html', static function ( $html, $product ) {
	return get_post_meta( $product->get_id(), '_members_price', true ) && ! is_user_logged_in() ? '<span>Log in for the price, or call 021 5555 1234</span>' : $html;
}, 10, 2 );

/** At least three, in threes. */
add_filter( 'woocommerce_quantity_input_args', static function ( $args, $product ) {
	return get_post_meta( $product->get_id(), '_in_threes', true ) ? array( 'min_value' => 3, 'step' => 3 ) + $args : $args;
}, 10, 2 );

/** A product whose price goes up once it is in the cart. */
add_action( 'woocommerce_before_calculate_totals', static function ( $cart ) {
	foreach ( $cart->get_cart() as $line ) {
		if ( get_post_meta( $line['product_id'], '_dearer_in_cart', true ) ) {
			$line['data']->set_price( '99' );
		}
	}
} );

add_filter( 'woocommerce_add_to_cart_validation', static function ( $ok, $product_id, $quantity, $variation_id = 0, $variation = array() ) {
	$GLOBALS['test_shop_asked'] = array( $product_id, $quantity, $variation_id, $variation );
	update_option( 'test_shop_asked', $GLOBALS['test_shop_asked'], false );
	$fault = get_option( 'test_shop_fault' );
	if ( 'slow_before' === $fault ) {
		sleep( 2 );
	}
	if ( 'die_before' === $fault ) {
		exit;
	}
	if ( 'refuse' === $fault ) {
		wc_add_notice( 'Not today.', 'error' );
		return false;
	}
	return $ok;
}, 10, 5 );

add_action( 'woocommerce_add_to_cart', static function () {
	if ( 'throw_inside' === get_option( 'test_shop_fault' ) ) {
		throw new Error( 'a broken plugin' );
	}
}, 99 );

/** After WooCommerce saved the cart, as the key is being marked: the answer is late, or never comes. */
add_filter( 'query', static function ( $sql ) {
	if ( preg_match( '/^\s*UPDATE \S*options SET option_value = .*_cart_[0-9a-f]{64}/s', $sql ) ) {
		$fault = $GLOBALS['wpdb']->dbh->query( "SELECT option_value FROM wp_options WHERE option_name = 'test_shop_fault'" )->fetch_row()[0] ?? '';
		if ( 'slow_after' === $fault ) {
			sleep( 2 );
		}
		if ( 'die_after' === $fault ) {
			exit;
		}
	}
	return $sql;
} );

/** WordPress's own logout, without the page that asks "do you really". */
add_action( 'init', static function () {
	if ( isset( $_GET['test_logout'] ) ) {
		wp_logout();
		wp_send_json( array( 'ok' => true ) );
	}
} );

/** What is in the cart, by WooCommerce, for whoever asks. */
add_action( 'template_redirect', static function () {
	if ( ! isset( $_GET['test_cart'] ) ) {
		return;
	}
	WC()->cart->calculate_totals();
	$lines = array();
	foreach ( WC()->cart->get_cart() as $line ) {
		$lines[] = array(
			'product'   => $line['product_id'],
			'variation' => $line['variation_id'],
			'chosen'    => $line['variation'],
			'quantity'  => $line['quantity'],
			'unit'      => wc_format_decimal( wc_get_price_to_display( $line['data'] ), 2 ),
		);
	}
	wp_send_json( array(
		'count'    => WC()->cart->get_cart_contents_count(),
		'lines'    => $lines,
		'coupons'  => WC()->cart->get_applied_coupons(),
		'notices'  => wc_get_notices(),
		'customer' => get_current_user_id(),
		'orders'   => count( wc_get_orders( array( 'limit' => -1, 'status' => 'any', 'return' => 'ids' ) ) ),
	) );
}, 1 );

/** The cart a theme shows on every page, with WooCommerce's own script that keeps it fresh. */
add_action( 'wp_enqueue_scripts', static function () {
	wp_enqueue_script( 'wc-cart-fragments' );
} );
add_action( 'wp_footer', static function () {
	echo '<div id="test-mini-cart"><div class="widget_shopping_cart_content"></div></div>';
} );
