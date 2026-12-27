<?php
/**
 * TEST ONLY (run.sh): installs the shop, then fills it.
 *
 *   php seed.php <site> <edition> <base url> install|seed
 *   php seed.php <site> <edition> <base url> connect|disconnect|switch-on|switch-off
 *   php seed.php <site> <edition> <base url> eval   PHP on stdin, inside WordPress
 */
list( , $site, $edition, $base, $what ) = $argv;
$_SERVER += array( 'HTTP_HOST' => (string) parse_url( $base, PHP_URL_HOST ) . ':' . parse_url( $base, PHP_URL_PORT ), 'SERVER_NAME' => '127.0.0.1', 'REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/' );
if ( 'install' === $what ) {
	define( 'WP_INSTALLING', true );
}
require $site . '/wp-load.php';

$slug  = $edition . '-woocommerce';
$space = array( 'webyar' => 'WebYar', 'respok' => 'Respok' )[ $edition ] . '\\WooCommerce\\';

if ( 'install' === $what ) {
	require_once ABSPATH . 'wp-admin/includes/upgrade.php';
	wp_install( 'Test shop', 'admin', 'admin@example.test', false, '', 'Admin12345!' );
	update_option( 'permalink_structure', '/%postname%/' );
	update_option( 'active_plugins', array( 'woocommerce/woocommerce.php', "$slug/$slug.php" ) );
	switch_theme( 'twentytwentyone' ); // a classic one: WooCommerce's own templates, its form included
	exit( 0 );
}

/** The record pairing leaves behind, written by the plugin's own store of it. */
function connect( string $space, string $base ): void {
	call_user_func( array( $space . 'Auth\\CredentialStore', 'save' ), array(
		'installation_id'     => '11111111-1111-4111-8111-111111111111',
		'workspace_id'        => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
		'connection_id'       => 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
		'store_id'            => $base,
		'protocol_version'    => constant( strtoupper( strtok( $space, '\\' ) ) . '_WC_PROTOCOL_VERSION' ),
		'installation_secret' => 'test-secret-woo-aaaaaaaaaaaaaaaaaaaa',
		'capabilities'        => array(),
		'approved_origin'     => $base,
		'created_at'          => time(),
		'rotated_at'          => null,
	) );
}
function turn( string $edition, bool $on ): void {
	$settings = (array) get_option( $edition . '_wc_settings', array() );
	update_option( $edition . '_wc_settings', array( 'cart' => $on ) + $settings );
}

switch ( $what ) {
	case 'connect':
		connect( $space, $base );
		exit( 0 );
	case 'disconnect':
		call_user_func( array( $space . 'Auth\\CredentialStore', 'clear' ) );
		exit( 0 );
	case 'switch-on':
	case 'switch-off':
		turn( $edition, 'switch-on' === $what );
		exit( 0 );
	case 'eval':
		eval( stream_get_contents( STDIN ) ); // phpcs:ignore
		exit( 0 );
}

WC_Install::install();
foreach ( array(
	'woocommerce_currency'              => 'USD',
	'woocommerce_default_country'       => 'DE',
	'woocommerce_default_customer_address' => 'base',
	'woocommerce_calc_taxes'            => 'yes',
	'woocommerce_prices_include_tax'    => 'no',
	'woocommerce_tax_display_shop'      => 'incl',
	'woocommerce_tax_display_cart'      => 'incl',
	'woocommerce_coming_soon'           => 'no',
	'woocommerce_manage_stock'          => 'yes',
	'woocommerce_stock_format'          => 'no_amount',
	'woocommerce_onboarding_profile'    => array( 'skipped' => true ),
) as $name => $value ) {
	update_option( $name, $value );
}
WC_Tax::_insert_tax_rate( array( 'tax_rate_country' => 'DE', 'tax_rate' => '10', 'tax_rate_name' => 'VAT', 'tax_rate_priority' => 1, 'tax_rate_compound' => 0, 'tax_rate_shipping' => 0, 'tax_rate_order' => 1, 'tax_rate_class' => '' ) );
add_role( 'wholesale', 'Wholesale', array( 'read' => true ) );
foreach ( array( 'ali' => 'customer', 'bita' => 'wholesale' ) as $login => $role ) {
	wp_insert_user( array( 'user_login' => $login, 'user_email' => "$login@example.test", 'user_pass' => 'Test12345!', 'role' => $role ) );
}

$shop = array();
$terms = array( 'pa_color' => array( 'Black' => 'black', 'White' => 'white' ), 'pa_size' => array( '41' => '41', '42' => '42', '43' => '43' ) );
foreach ( $terms as $taxonomy => $names ) {
	wc_create_attribute( array( 'name' => ucfirst( substr( $taxonomy, 3 ) ), 'slug' => $taxonomy ) );
	register_taxonomy( $taxonomy, array( 'product' ) );
	foreach ( $names as $name => $term_slug ) {
		wp_insert_term( (string) $name, $taxonomy, array( 'slug' => $term_slug ) );
	}
}
delete_transient( 'wc_attribute_taxonomies' );

$make = static function ( WC_Product $product, string $name, array $set = array(), array $meta = array() ) use ( &$shop ) {
	$product->set_name( $name );
	$product->set_status( 'publish' );
	foreach ( $set as $field => $value ) {
		$product->{"set_$field"}( $value );
	}
	foreach ( $meta as $key => $value ) {
		$product->update_meta_data( $key, $value );
	}
	return $product->save();
};
$variable = static function ( string $name, array $attributes, array $variations ) use ( $make, &$shop ) {
	$list = array();
	foreach ( $attributes as $attribute_name => $options ) {
		$one = new WC_Product_Attribute();
		$tax = 0 === strpos( $attribute_name, 'pa_' );
		$one->set_id( $tax ? wc_attribute_taxonomy_id_by_name( $attribute_name ) : 0 );
		$one->set_name( $attribute_name );
		$one->set_options( $tax ? array_map( static function ( $s ) use ( $attribute_name ) { return get_term_by( 'slug', $s, $attribute_name )->term_id; }, $options ) : $options );
		$one->set_visible( true );
		$one->set_variation( true );
		$list[] = $one;
	}
	$id  = $make( new WC_Product_Variable(), $name, array( 'attributes' => $list ) );
	$ids = array();
	foreach ( $variations as $key => $set ) {
		$one = new WC_Product_Variation();
		$one->set_parent_id( $id );
		foreach ( $set as $field => $value ) {
			$one->{"set_$field"}( $value );
		}
		$ids[ $key ] = $one->save();
	}
	WC_Product_Variable::sync( $id );
	return array( $id, $ids );
};

// White in 42 does not exist, and black in 41 is sold out while both words are sold elsewhere.
list( $shop['shoe'], $shop['shoes'] ) = $variable( 'Runner <b>shoe</b> &amp; laces', array( 'pa_color' => array( 'black', 'white' ), 'pa_size' => array( '41', '42', '43' ) ), array(
	'black42' => array( 'attributes' => array( 'pa_color' => 'black', 'pa_size' => '42' ), 'regular_price' => '120', 'sale_price' => '100', 'manage_stock' => true, 'stock_quantity' => 5 ),
	'black41' => array( 'attributes' => array( 'pa_color' => 'black', 'pa_size' => '41' ), 'regular_price' => '120', 'manage_stock' => true, 'stock_quantity' => 0 ),
	'white41' => array( 'attributes' => array( 'pa_color' => 'white', 'pa_size' => '41' ), 'regular_price' => '80' ),
	'off43'   => array( 'attributes' => array( 'pa_color' => 'white', 'pa_size' => '43' ), 'regular_price' => '80', 'status' => 'private' ),
) );
// "Any" of an attribute the shop wrote by hand, in Persian.
list( $shop['any'], $shop['anys'] ) = $variable( 'Mug', array( 'رنگ' => array( 'سبز', 'زرد تیره' ), 'Print' => array( 'Cat & dog', 'None' ) ), array(
	'any' => array( 'attributes' => array( sanitize_title( 'رنگ' ) => '', 'print' => 'Cat & dog' ), 'regular_price' => '10' ),
) );
$shop['simple']   = $make( new WC_Product_Simple(), 'Notebook', array( 'regular_price' => '10', 'manage_stock' => true, 'stock_quantity' => 4 ) );
$shop['plain']    = $make( new WC_Product_Simple(), 'Pen', array( 'regular_price' => '3.333' ) );
$shop['members']  = $make( new WC_Product_Simple(), 'Members lamp', array( 'regular_price' => '777' ), array( '_members_price' => 1 ) );
$shop['noprice']  = $make( new WC_Product_Simple(), 'Ask us', array( 'regular_price' => '' ) );
$shop['single']   = $make( new WC_Product_Simple(), 'Ticket', array( 'regular_price' => '20', 'sold_individually' => true ) );
$shop['threes']   = $make( new WC_Product_Simple(), 'Cans', array( 'regular_price' => '2' ), array( '_in_threes' => 1 ) );
$shop['back']     = $make( new WC_Product_Simple(), 'Kettle', array( 'regular_price' => '30', 'manage_stock' => true, 'stock_quantity' => 1, 'backorders' => 'notify' ) );
$shop['soldout']  = $make( new WC_Product_Simple(), 'Old radio', array( 'regular_price' => '15', 'stock_status' => 'outofstock' ) );
$shop['dearer']   = $make( new WC_Product_Simple(), 'Surprise', array( 'regular_price' => '9' ), array( '_dearer_in_cart' => 1 ) );
$shop['external'] = $make( new WC_Product_External(), 'Elsewhere', array( 'regular_price' => '5', 'product_url' => 'https://example.test/' ) );
$shop['grouped']  = $make( new WC_Product_Grouped(), 'A set', array( 'children' => array( $shop['simple'] ) ) );
$shop['draft']    = $make( new WC_Product_Simple(), 'Not yet', array( 'regular_price' => '5', 'status' => 'draft' ) );
$shop['hidden']   = $make( new WC_Product_Simple(), 'Backroom', array( 'regular_price' => '5', 'catalog_visibility' => 'hidden' ) );
$coupon = new WC_Coupon();
$coupon->set_code( 'half' );
$coupon->set_amount( 50 );
$coupon->set_discount_type( 'percent' );
$coupon->save();

connect( $space, $base );
update_option( $edition . '_wc_settings', array( 'app_url' => 'https://app.example.test', 'api_url' => 'https://api.example.test', 'auto_widget' => true ) );
turn( $edition, true );
flush_rewrite_rules();
echo wp_json_encode( $shop );
