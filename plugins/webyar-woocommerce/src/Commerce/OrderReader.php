<?php
namespace WebYar\WooCommerce\Commerce;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Normalizes WooCommerce orders using ONLY wc_get_order()/WC_Order/
 * WC_Order_Query — HPOS-safe by construction (spec §4). Returns masked
 * contact info by default; full values are never sent unless Web Yar has
 * already authorized the specific request (verified customer/guest).
 */
final class OrderReader {

	/** How many of a customer's own orders are searched for the number they give. */
	private const NUMBER_SEARCH_LIMIT = 50;

	/** Country code included: less than this names no phone. */
	private const MIN_PHONE_DIGITS = 8;

	public static function find( string $external_id ): ?\WC_Order {
		// Never let a partial numeric string resolve another order, or a refund
		// masquerade as an order (WC_Order_Refund extends WC_Order).
		if ( ! preg_match( '/^[1-9][0-9]*$/', $external_id ) ) {
			return null;
		}
		$order = wc_get_order( (int) $external_id );
		return $order instanceof \WC_Order && 'shop_order' === $order->get_type() && (string) $order->get_id() === $external_id ? $order : null;
	}

	/**
	 * A customer's own order by the number they know it by. A shop may number
	 * its orders with a plugin, so that number is looked for first, in their
	 * latest orders; a question often names its digits alone (1042 for
	 * WC-1042). Where numbers are WooCommerce's ids, the id answers at once.
	 */
	public static function find_for_customer( string $external_customer_id, string $asked ): ?\WC_Order {
		$asked = ltrim( trim( $asked ), '#' );
		$by_id = self::find( $asked );
		if ( $by_id && (string) $by_id->get_customer_id() !== $external_customer_id ) {
			$by_id = null;
		}
		if ( '' === $asked || ( $by_id && self::number( $by_id ) === $asked ) ) {
			return $by_id;
		}
		$orders = self::latest_orders( $external_customer_id, self::NUMBER_SEARCH_LIMIT );
		foreach ( array( '/^#?%s$/i', '/[^0-9]%s$/i' ) as $pattern ) {
			foreach ( $orders as $order ) {
				if ( preg_match( sprintf( $pattern, preg_quote( $asked, '/' ) ), self::number( $order ) ) ) {
					return $order;
				}
			}
		}
		return $by_id;
	}

	/** The number the shop shows the customer: the id, unless a plugin numbers the orders. */
	private static function number( \WC_Order $order ): string {
		return trim( wp_strip_all_tags( (string) $order->get_order_number() ) );
	}

	/** @return \WC_Order[] the newest first; HPOS-safe via WC_Order_Query */
	private static function latest_orders( string $external_customer_id, int $limit ): array {
		return wc_get_orders(
			array(
				'customer_id' => (int) $external_customer_id,
				'type'        => 'shop_order',
				'limit'       => $limit,
				'orderby'     => 'date',
				'order'       => 'DESC',
				'return'      => 'objects',
			)
		);
	}

	public static function to_canonical( \WC_Order $order ): array {
		$currency    = $order->get_currency();
		$line_items  = array();
		foreach ( $order->get_items() as $item ) {
			if ( ! $item instanceof \WC_Order_Item_Product ) {
				continue;
			}
			$line_items[] = array(
				'product_id' => $item->get_product_id() ? (string) $item->get_product_id() : null,
				'title'      => wp_strip_all_tags( $item->get_name() ),
				'quantity'   => (int) $item->get_quantity(),
				'total'      => (string) $item->get_total(),
			);
		}

		return array(
			'external_id'  => (string) $order->get_id(),
			'number'       => self::number( $order ),
			'status'       => self::map_status( $order->get_status() ),
			'currency'     => $currency,
			'total'        => (string) $order->get_total(),
			'created_at'   => $order->get_date_created() ? $order->get_date_created()->date( 'c' ) : null,
			'updated_at'   => $order->get_date_modified() ? $order->get_date_modified()->date( 'c' ) : null,
			'line_items'   => array_slice( $line_items, 0, 30 ),
			'masked_email' => self::mask_email( $order->get_billing_email() ),
			'masked_phone' => self::mask_phone( $order->get_billing_phone() ),
		);
	}

	/** One customer's latest orders, as summaries. */
	public static function orders_for_customer( string $external_customer_id, int $limit = 5 ): array {
		return array_map(
			static function ( \WC_Order $order ) {
				return array(
					'external_id' => (string) $order->get_id(),
					'number'      => self::number( $order ),
					'status'      => self::map_status( $order->get_status() ),
					'currency'    => $order->get_currency(),
					'total'       => (string) $order->get_total(),
					'created_at'  => $order->get_date_created() ? $order->get_date_created()->date( 'c' ) : null,
				);
			},
			self::latest_orders( $external_customer_id, min( max( $limit, 1 ), 10 ) )
		);
	}

	/**
	 * Boolean-only contact match — never returns unmasked values (spec §29).
	 * An order without the contact matches nothing.
	 */
	public static function contact_matches( \WC_Order $order, ?string $email, ?string $phone ): bool {
		if ( $email ) {
			$own = strtolower( trim( $order->get_billing_email() ) );
			return '' !== $own && hash_equals( $own, strtolower( trim( $email ) ) );
		}
		if ( $phone ) {
			$code = self::calling_code( $order );
			$own  = self::full_phone( $order->get_billing_phone(), $code );
			return strlen( $own ) >= self::MIN_PHONE_DIGITS && hash_equals( $own, self::full_phone( $phone, $code ) );
		}
		return false;
	}

	/**
	 * A phone as its digits in full, country first. Without a + or 00 it is one
	 * of the order's country, with its leading 0 or without; a longer one that
	 * already starts with the country's code is taken as written in full.
	 */
	private static function full_phone( string $phone, string $code ): string {
		$digits = self::digits( $phone );
		if ( '+' === substr( trim( $phone ), 0, 1 ) ) {
			$full = $digits;
		} elseif ( 0 === strpos( $digits, '00' ) ) {
			$full = substr( $digits, 2 );
		} elseif ( '' !== $code && 0 === strpos( $digits, $code ) && strlen( $digits ) > 10 ) {
			$full = $digits;
		} else {
			$full = $code . $digits;
		}
		// "+98 (0)912 …": the 0 is only dialled inside the country.
		return '' !== $code && 0 === strpos( $full, $code . '0' ) ? $code . ltrim( substr( $full, strlen( $code ) ), '0' ) : $full;
	}

	/** The calling code of the order's country, else of the shop's, without its +. */
	private static function calling_code( \WC_Order $order ): string {
		$countries = WC()->countries;
		$code      = $countries->get_country_calling_code( $order->get_billing_country() ?: $countries->get_base_country() );
		return preg_match( '/^\+?([0-9]+)/', (string) $code, $m ) ? $m[1] : '';
	}

	/** The digits of a phone, whichever keyboard typed them. */
	private static function digits( string $phone ): string {
		$persian = array( '۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹' );
		$arabic  = array( '٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩' );
		$ascii   = range( 0, 9 );
		return (string) preg_replace( '/[^0-9]/', '', str_replace( $arabic, $ascii, str_replace( $persian, $ascii, $phone ) ) );
	}

	private static function map_status( string $wc_status ): string {
		$map = array(
			'pending'    => 'pending',
			'processing' => 'processing',
			'on-hold'    => 'on_hold',
			'completed'  => 'completed',
			'cancelled'  => 'cancelled',
			'refunded'   => 'refunded',
			'failed'     => 'failed',
		);
		return $map[ $wc_status ] ?? 'unknown';
	}

	private static function mask_email( string $email ): ?string {
		if ( '' === $email || false === strpos( $email, '@' ) ) {
			return null;
		}
		list( $local, $domain ) = explode( '@', $email, 2 );
		$visible = mb_substr( $local, 0, 2 );
		return $visible . str_repeat( '*', max( 1, mb_strlen( $local ) - 2 ) ) . '@' . $domain;
	}

	private static function mask_phone( string $phone ): ?string {
		$digits = self::digits( $phone );
		if ( strlen( $digits ) < 4 ) {
			return null;
		}
		return str_repeat( '*', strlen( $digits ) - 4 ) . substr( $digits, -4 );
	}
}
