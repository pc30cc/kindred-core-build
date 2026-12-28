<?php
namespace WebYar\WooCommerce\Commerce;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Normalizes WooCommerce products into the canonical CommerceProduct shape
 * (shared/commerce/types.ts on the Web Yar side). Uses ONLY official CRUD
 * APIs (wc_get_product, WC_Product, WC_Product_Variation) — never direct
 * wp_posts/wp_postmeta queries (spec §4 — HPOS compatibility by
 * construction).
 */
final class ProductReader {

	private const MAX_VARIANTS      = 50;
	private const SHORT_DESC_LENGTH = 500;

	/** Private wc_get_products() query var: only products is_public() says yes to (query_public_only()). */
	public const PUBLIC_ONLY = 'webyar_public_only';

	/** Unix time of the last change that moved every price at once (tax settings, rates, currency). */
	public const PRICES_SINCE_OPTION = 'webyar_wc_prices_since';

	/** What a round price was shown as when the rates were last looked at (look_at_tax_rates()). */
	private const TAXES_SHOWN_OPTION = 'webyar_wc_taxes_shown';

	/**
	 * May this product be told to a visitor? Only what the shop itself shows
	 * everyone: published, listed in the catalogue and open without a
	 * password, and not kept to members by a plugin of the shop's; for a
	 * variation, an enabled one of such a product. Everything that leaves the
	 * shop about a product asks this first.
	 */
	public static function is_public( \WC_Product $product ): bool {
		if ( 'publish' !== $product->get_status() ) {
			return false;
		}
		if ( $product->is_type( 'variation' ) ) {
			$parent = wc_get_product( $product->get_parent_id() );
			return $parent instanceof \WC_Product && ! $parent->is_type( 'variation' ) && self::is_public( $parent );
		}
		return 'hidden' !== $product->get_catalog_visibility() && '' === (string) $product->get_post_password()
			&& self::as_guest( static function () use ( $product ) { return (bool) apply_filters( 'woocommerce_product_is_visible', true, $product->get_id() ); }, true );
	}

	/**
	 * Does the shop show a price of it to whoever asks? Shops hide it with a
	 * text of their own ("Log in to see prices", "Call 021…"), so a digit is
	 * not enough: it has to be the amount, or money as WooCommerce writes it.
	 */
	public static function price_is_shown( \WC_Product $product ): bool {
		if ( '' === (string) $product->get_price() ) {
			return false;
		}
		$html  = (string) $product->get_price_html();
		$plain = static function ( string $text ): string {
			return trim( (string) preg_replace( '/\s+/u', ' ', html_entity_decode( wp_strip_all_tags( $text ), ENT_QUOTES | ENT_HTML5, 'UTF-8' ) ) );
		};
		return false !== strpos( $html, 'woocommerce-Price-amount' )
			|| ( '' !== $html && false !== strpos( $plain( $html ), $plain( wc_price( wc_get_price_to_display( $product ) ) ) ) );
	}

	/** It (or the product it is a variation of) has a price, and the shop keeps it from a visitor who is not signed in: then no amount of it leaves the shop. */
	public static function is_price_hidden( \WC_Product $product ): bool {
		$parent = $product->is_type( 'variation' ) ? wc_get_product( $product->get_parent_id() ) : null;
		return self::is_own_price_hidden( $product ) || ( $parent instanceof \WC_Product && self::is_own_price_hidden( $parent ) );
	}

	private static function is_own_price_hidden( \WC_Product $product ): bool {
		return '' !== (string) $product->get_price()
			&& ! self::as_guest( static function () use ( $product ) { return self::price_is_shown( $product ); }, false );
	}

	/**
	 * What the shop's own rules say to a visitor who is not signed in: this
	 * runs inside an administrator's save and a customer's checkout as well.
	 *
	 * @param mixed $otherwise where another plugin's rule breaks without a person: never at the cost of that save
	 * @return mixed
	 */
	private static function as_guest( callable $read, $otherwise ) {
		$shopper = WC()->customer;
		$user    = get_current_user_id();
		try {
			WC()->customer = new \WC_Customer();
			if ( $user ) {
				wp_set_current_user( 0 );
			}
			return $read();
		} catch ( \Throwable $e ) {
			return $otherwise;
		} finally {
			if ( $user ) {
				wp_set_current_user( $user );
			}
			WC()->customer = $shopper;
		}
	}

	/**
	 * is_public() as a condition of the query itself, so that a page or a limit
	 * counts only products that may leave the shop: a page of the export that
	 * is cut from the hidden ones as well can come out empty with more to
	 * follow. Hooked beside ProductController's price range.
	 *
	 * @param array<string,mixed> $wp_query_args
	 * @param array<string,mixed> $query_vars
	 * @return array<string,mixed>
	 */
	public static function query_public_only( array $wp_query_args, array $query_vars ): array {
		if ( empty( $query_vars[ self::PUBLIC_ONLY ] ) ) {
			return $wp_query_args;
		}
		$listed = array( 'relation' => 'OR' ); // hidden is both of these at once
		foreach ( array( 'exclude-from-catalog', 'exclude-from-search' ) as $term ) {
			$listed[] = array( 'taxonomy' => 'product_visibility', 'field' => 'slug', 'terms' => array( $term ), 'operator' => 'NOT IN' );
		}
		$wp_query_args['has_password'] = false;
		$wp_query_args['tax_query'][]  = $listed; // phpcs:ignore
		return $wp_query_args;
	}

	public static function to_canonical( \WC_Product $product ): array {
		$currency = get_woocommerce_currency();
		$hidden   = self::is_price_hidden( $product );
		$price    = static function ( $stored ) use ( $product, $currency, $hidden ): ?array {
			return $hidden ? null : self::money( self::display_price( $product, $stored ), $currency );
		};

		$data = array(
			'externalId'        => (string) $product->get_id(),
			'type'              => self::map_type( $product ),
			'sku'               => $product->get_sku() ?: null,
			'title'             => wp_strip_all_tags( $product->get_name() ),
			'shortDescription'  => self::bounded_text( $product->get_short_description() ?: $product->get_description() ),
			'canonicalUrl'      => get_permalink( $product->get_id() ) ?: null,
			'imageUrl'          => self::image_url( $product ),
			'currency'          => $currency,
			'regularPrice'      => $price( $product->get_regular_price() ),
			'salePrice'         => $product->is_on_sale() ? $price( $product->get_sale_price() ) : null,
			'effectivePrice'    => $price( $product->get_price() ),
			// Always said, so that Web Yar can tell a shop that hides nothing from a build that could not know.
			'priceHidden'       => $hidden,
			'priceRange'        => null,
			'stockState'        => self::stock_state( $product ),
			'stockQuantity'     => $product->managing_stock() ? $product->get_stock_quantity() : null,
			'categories'        => self::taxonomy_terms( $product->get_id(), 'product_cat' ),
			'tags'              => self::taxonomy_terms( $product->get_id(), 'product_tag' ),
			'attributes'        => self::attributes( $product ),
			'variants'          => array(),
			'isVirtual'         => $product->is_virtual(),
			'isDownloadable'    => $product->is_downloadable(),
			'updatedAt'         => self::updated_at( $product ),
		);

		if ( $product->is_type( 'variable' ) && $product instanceof \WC_Product_Variable ) {
			$data['priceRange'] = $hidden ? null : self::price_range( $product, $currency );
			$variation_ids = $product->get_children();
			foreach ( array_slice( $variation_ids, 0, self::MAX_VARIANTS ) as $variation_id ) {
				$variation = wc_get_product( $variation_id );
				// A variation switched off in the product is not for sale.
				if ( $variation instanceof \WC_Product_Variation && 'publish' === $variation->get_status() ) {
					$data['variants'][] = self::variant_to_canonical( $variation, $currency, $hidden );
				}
			}
		}

		/**
		 * Extension point — third parties may enrich (never replace secrets
		 * into) the outgoing product payload.
		 *
		 * @param array       $data
		 * @param \WC_Product $product
		 */
		return apply_filters( 'webyar_commerce_product_payload', $data, $product );
	}

	/**
	 * The same with the product's name and page in that language, where a
	 * multilingual plugin has it: such a plugin keeps each translation as a
	 * product of its own, and WPML's public hook (Polylang answers it too) says
	 * which. The id, the prices and the stock stay the asked product's.
	 *
	 * @param array  $data     to_canonical() of it
	 * @param string $language e.g. 'de', 'pt-BR'
	 */
	public static function in_language( array $data, \WC_Product $product, string $language ): array {
		$language = strtolower( $language );
		if ( ! preg_match( '/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/', $language ) || ! has_filter( 'wpml_object_id' ) ) {
			return $data;
		}
		// `pt-br` is WPML's name of it, `pt` may be the shop's own.
		foreach ( array_unique( array( $language, explode( '-', $language )[0] ) ) as $code ) {
			$id = (int) apply_filters( 'wpml_object_id', $product->get_id(), 'product', false, $code );
			if ( $id === $product->get_id() ) {
				break; // it is in that language itself
			}
			$translation = $id ? wc_get_product( $id ) : null;
			if ( $translation instanceof \WC_Product && self::is_public( $translation ) ) {
				$page          = (string) get_permalink( $id );
				$data['title'] = wp_strip_all_tags( $translation->get_name() );
				// A language on a domain of its own is another site to Web Yar.
				if ( '' !== $page && wp_parse_url( $page, PHP_URL_HOST ) === wp_parse_url( (string) $data['canonicalUrl'], PHP_URL_HOST ) ) {
					$data['canonicalUrl'] = $page;
				}
				break;
			}
		}
		return $data;
	}

	/**
	 * The lowest and the highest price of ALL its variations, as the shop's own
	 * range says them, with the regular price of the lowest: `variants` lists
	 * only the first ones.
	 *
	 * @return array{min:array,max:array,regular:?array}|null
	 */
	private static function price_range( \WC_Product_Variable $product, string $currency ): ?array {
		$all    = self::in_own_country( static function () use ( $product ) { return $product->get_variation_prices( true ); }, array() );
		$prices = array_filter( (array) ( $all['price'] ?? array() ), 'is_numeric' );
		if ( ! $prices ) {
			return null;
		}
		asort( $prices, SORT_NUMERIC );
		$money   = static function ( $amount ) use ( $currency ): ?array {
			return is_numeric( $amount ) ? self::money( wc_format_decimal( $amount, wc_get_price_decimals(), true ), $currency ) : null;
		};
		$regular = $all['regular_price'][ array_key_first( $prices ) ] ?? null;
		return array( 'min' => $money( reset( $prices ) ), 'max' => $money( end( $prices ) ), 'regular' => $money( $regular ) );
	}

	/** @param bool|null $hidden the product's own answer to is_price_hidden(), where it was asked already */
	public static function variant_to_canonical( \WC_Product_Variation $variation, ?string $currency = null, ?bool $hidden = null ): array {
		$currency = $currency ?: get_woocommerce_currency();
		$hidden   = null === $hidden ? self::is_price_hidden( $variation ) : $hidden || self::is_own_price_hidden( $variation );
		$price    = static function ( $stored ) use ( $variation, $currency, $hidden ): ?array {
			return $hidden ? null : self::money( self::display_price( $variation, $stored ), $currency );
		};
		$attributes = array();
		foreach ( $variation->get_variation_attributes( false ) as $attr_name => $value ) {
			$clean = preg_replace( '/^attribute_/', '', $attr_name );
			$attributes[ wc_attribute_label( $clean ) ] = wc_attribute_label( $value ) ?: $value;
		}

		// Variant stock is NEVER assumed equal to the parent product's stock
		// (spec §13) — WC_Product_Variation carries its own stock state.
		return array(
			'externalId'     => (string) $variation->get_id(),
			'sku'            => $variation->get_sku() ?: null,
			'attributes'     => $attributes,
			'regularPrice'   => $price( $variation->get_regular_price() ),
			'salePrice'      => $variation->is_on_sale() ? $price( $variation->get_sale_price() ) : null,
			'effectivePrice' => $price( $variation->get_price() ),
			'priceHidden'    => $hidden,
			'stockState'     => self::stock_state( $variation ),
			'stockQuantity'  => $variation->managing_stock() ? $variation->get_stock_quantity() : null,
			'imageUrl'       => self::image_url( $variation ),
			'updatedAt'      => self::updated_at( $variation ),
		);
	}

	/**
	 * A stored price as the product page shows it: with or without tax, by
	 * the shop's own display setting. Read for a visitor of the shop's own
	 * country who is nobody in particular: this runs inside shoppers'
	 * requests too, and what one of them would pay is not the shop's price.
	 *
	 * @param mixed $stored
	 * @return mixed the price as a decimal string; no price stays as it is
	 */
	public static function display_price( \WC_Product $product, $stored ) {
		if ( '' === $stored || null === $stored || ! $product->is_taxable() ) {
			return $stored;
		}
		return self::in_own_country( static function () use ( $product, $stored ) {
			return wc_format_decimal( wc_get_price_to_display( $product, array( 'price' => $stored ) ), wc_get_price_decimals(), true );
		}, $stored );
	}

	/**
	 * @param mixed $otherwise where another plugin's tax rule needs a shopper:
	 *                         never at the cost of the save or the checkout this runs in
	 * @return mixed
	 */
	private static function in_own_country( callable $read, $otherwise ) {
		$shopper        = WC()->customer;
		WC()->customer = null;
		add_filter( 'woocommerce_get_tax_location', array( __CLASS__, 'locate_in_own_country' ) );
		try {
			return $read();
		} catch ( \Throwable $e ) {
			return $otherwise;
		} finally {
			remove_filter( 'woocommerce_get_tax_location', array( __CLASS__, 'locate_in_own_country' ) );
			WC()->customer = $shopper;
		}
	}

	/**
	 * A shop that locates each visitor has no tax location without one. Every
	 * other setting already names it (or, on purpose, none).
	 *
	 * @param mixed $location
	 * @return mixed
	 */
	public static function locate_in_own_country( $location ) {
		$located = in_array( get_option( 'woocommerce_default_customer_address' ), array( 'geolocation', 'geolocation_ajax' ), true );
		if ( ! empty( $location ) || ! $located ) {
			return $location;
		}
		$shop = WC()->countries;
		return array( $shop->get_base_country(), $shop->get_base_state(), $shop->get_base_postcode(), $shop->get_base_city() );
	}

	/**
	 * Registered once from Plugin::boot(): the settings that change every price
	 * without touching a product. The tax rates do too: look_at_tax_rates().
	 */
	public static function register_price_hooks(): void {
		$settings = array( 'calc_taxes', 'prices_include_tax', 'tax_display_shop', 'tax_based_on', 'default_country', 'default_customer_address', 'currency', 'price_num_decimals' );
		foreach ( $settings as $setting ) {
			add_action( 'update_option_woocommerce_' . $setting, array( __CLASS__, 'all_prices_changed' ), 10, 0 );
		}
	}

	public static function all_prices_changed(): void {
		update_option( self::PRICES_SINCE_OPTION, time(), false );
	}

	/**
	 * Did a tax rate change what the product pages show? Asked at the start
	 * of each export and not when a rate is written: a tax service writes one
	 * for the address of every shopper, during the checkout, and hardly any of
	 * them is the shop's own. So a price, large enough for the smallest change
	 * of a rate to show, is read once per tax class as the pages show it.
	 */
	public static function look_at_tax_rates(): void {
		$shown = array();
		try {
			foreach ( array_merge( array( '' ), \WC_Tax::get_tax_class_slugs() ) as $tax_class ) {
				$probe = new \WC_Product();
				$probe->set_tax_class( $tax_class );
				$shown[] = $tax_class . '=' . self::display_price( $probe, '1000000000' );
			}
		} catch ( \Throwable $e ) {
			// Another plugin's tax rule that needs a product of the shop: never
			// at the cost of the export.
			return;
		}
		// A plugin that writes prices its own way may hide them from guests: once
		// it is there, or once this build first knows of it, every price is said anew.
		if ( has_filter( 'woocommerce_get_price_html' ) ) {
			$shown[] = 'written by a plugin';
		}
		$shown = implode( '|', $shown );
		$known = get_option( self::TAXES_SHOWN_OPTION, null );
		if ( $shown === $known ) {
			return;
		}
		if ( null !== $known ) {
			self::all_prices_changed();
		}
		update_option( self::TAXES_SHOWN_OPTION, $shown, false );
	}

	/**
	 * When every price last changed at once. A product's modified date does
	 * not move with it, so the export and the version of what is sent count
	 * from here. Builds before 1.2.7 sent prices without the display setting:
	 * a shop with taxes starts at its first read by this one.
	 */
	public static function prices_since(): int {
		$since = get_option( self::PRICES_SINCE_OPTION, null );
		if ( null === $since ) {
			$since = wc_tax_enabled() ? time() : 0;
			update_option( self::PRICES_SINCE_OPTION, $since, false );
		}
		return (int) $since;
	}

	private static function map_type( \WC_Product $product ): string {
		if ( $product->is_type( 'variable' ) ) {
			return 'variable';
		}
		if ( $product->is_type( 'grouped' ) ) {
			return 'grouped';
		}
		if ( $product->is_type( 'external' ) ) {
			return 'external';
		}
		return 'simple';
	}

	private static function stock_state( \WC_Product $product ): string {
		if ( $product->is_on_backorder() ) {
			return 'backorder';
		}
		if ( $product->is_in_stock() ) {
			return 'in_stock';
		}
		if ( false === $product->is_in_stock() ) {
			return 'out_of_stock';
		}
		return 'unknown';
	}

	private static function money( $amount, string $currency ): ?array {
		if ( '' === $amount || null === $amount ) {
			return null;
		}
		// WooCommerce returns a decimal-string price; the store's own
		// minor-unit convention is passed through as-is — never re-based to
		// USD cents (spec §68/§69).
		return array(
			'amountMinor' => (string) $amount,
			'currency'    => $currency,
		);
	}

	private static function image_url( \WC_Product $product ): ?string {
		$image_id = $product->get_image_id();
		if ( ! $image_id ) {
			return null;
		}
		$url = wp_get_attachment_image_url( $image_id, 'medium' );
		return $url ?: null;
	}

	private static function bounded_text( string $html ): ?string {
		$text = trim( wp_strip_all_tags( $html ) );
		if ( '' === $text ) {
			return null;
		}
		return mb_substr( $text, 0, self::SHORT_DESC_LENGTH );
	}

	private static function taxonomy_terms( int $product_id, string $taxonomy ): array {
		$terms = get_the_terms( $product_id, $taxonomy );
		if ( ! is_array( $terms ) ) {
			return array();
		}
		return array_map(
			static fn( $term ) => array(
				'id'   => (string) $term->term_id,
				'name' => $term->name,
				'slug' => $term->slug,
			),
			array_slice( $terms, 0, 20 )
		);
	}

	private static function attributes( \WC_Product $product ): array {
		$result = array();
		foreach ( $product->get_attributes() as $attribute ) {
			if ( ! $attribute instanceof \WC_Product_Attribute ) {
				continue;
			}
			$values = $attribute->is_taxonomy()
				? wp_list_pluck( $attribute->get_terms() ?: array(), 'name' )
				: $attribute->get_options();
			$result[] = array(
				'name'              => wc_attribute_label( $attribute->get_name() ),
				'values'            => array_slice( array_map( 'strval', $values ), 0, 30 ),
				'usedForVariations' => $attribute->get_variation(),
			);
		}
		return array_slice( $result, 0, 20 );
	}

	/** The version of what is told about a product: its last edit, or the later moment every price changed. */
	public static function updated_at( \WC_Product $product ): string {
		$date     = $product->get_date_modified();
		$modified = $date ? $date->getTimestamp() : 0;
		return gmdate( 'c', $modified ? max( $modified, self::prices_since() ) : time() );
	}
}
