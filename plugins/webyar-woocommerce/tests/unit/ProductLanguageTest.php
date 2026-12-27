<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Rest\ProductController;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * A shop that has its products in several languages: Web Yar names the visitor's
 * and is answered with the name and the page the shop has in it. The
 * translations here are answered as WPML documents its `wpml_object_id` hook:
 * the product a translation is, or null.
 */
final class ProductLanguageTest extends TestCase {

	/** @var array<string,int> by language code; the product asked for is 5 */
	private $translations = array( 'en' => 5, 'de' => 6 );

	protected function setUp(): void {
		$GLOBALS['__webyar_test_products'] = array();
		webyar_test_connect();
		new WC_Product( array( 'id' => 5, 'name' => 'Red shoe', 'price' => '19.90', 'regular_price' => '25', 'sale_price' => '19.90' ) );
		new WC_Product( array( 'id' => 6, 'name' => 'Roter <b>Schuh</b>', 'price' => '99', 'regular_price' => '99' ) );
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_filters'] = array();
		unset( $GLOBALS['__webyar_test_permalinks'] );
	}

	private function in_several_languages(): void {
		add_filter( 'wpml_object_id', function ( $id, $type, $or_the_original, $language ) {
			$this->assertSame( array( 'product', false ), array( $type, $or_the_original ) );
			return 5 === $id ? $this->translations[ $language ] ?? null : null;
		}, 10, 4 );
	}

	/** @param mixed $language */
	private function asked( $language ): array {
		$answer = ( new ProductController() )->resolve( new WP_REST_Request( array( 'ids' => array( '5' ), 'language' => $language ) ) )->get_data();
		$this->assertCount( 1, $answer['products'] );
		return $answer['products'][0];
	}

	public function test_a_product_is_named_in_the_language_asked_for(): void {
		$own = $this->asked( null );
		$this->in_several_languages();
		$told = $this->asked( 'de' );
		$this->assertSame( array( 'Roter Schuh', 'https://shop.example.com/?p=6' ), array( $told['title'], $told['canonicalUrl'] ) );
		// Everything else is of the product that was asked for: its translation is not what is sold here.
		$this->assertSame( array_diff_key( $own, array( 'title' => 1, 'canonicalUrl' => 1 ) ), array_diff_key( $told, array( 'title' => 1, 'canonicalUrl' => 1 ) ) );
		$this->assertSame( array( '5', '19.90' ), array( $told['externalId'], $told['effectivePrice']['amountMinor'] ) );
	}

	/** @return array<string,array{0:mixed}> */
	public function without_one(): array {
		return array(
			'its own language'      => array( 'en' ),
			'no translation'        => array( 'fr' ),
			'no language'           => array( null ),
			'nothing'               => array( '' ),
			'not a language'        => array( 'de; DROP' ),
			'not even a text'       => array( array( 'de' ) ),
			'one that is not ready' => array( 'tr' ),
			'one that is gone'      => array( 'it' ),
		);
	}

	/**
	 * @dataProvider without_one
	 * @param mixed $language
	 */
	public function test_it_keeps_its_own_name_where_the_shop_has_no_other( $language ): void {
		$own = $this->asked( null );
		$this->translations += array( 'tr' => 7, 'it' => 77 );
		new WC_Product( array( 'id' => 7, 'name' => 'Taslak', 'status' => 'draft' ) );
		$this->in_several_languages();
		$this->assertSame( $own, $this->asked( $language ) );
	}

	public function test_a_shop_in_one_language_is_asked_nothing_more(): void {
		$this->assertSame( $this->asked( null ), $this->asked( 'de' ) );
	}

	public function test_a_language_goes_by_the_shop_s_own_code_for_it(): void {
		$this->in_several_languages();
		new WC_Product( array( 'id' => 8, 'name' => 'Sapato vermelho' ) );
		foreach ( array( 'pt-br', 'pt' ) as $code ) {
			$this->translations = array( 'en' => 5, $code => 8 );
			$this->assertSame( 'Sapato vermelho', $this->asked( 'pt-BR' )['title'], $code );
		}
	}

	public function test_the_page_of_a_language_on_another_domain_is_not_taken(): void {
		$this->in_several_languages();
		$GLOBALS['__webyar_test_permalinks'] = array( 6 => 'https://shop.example.de/roter-schuh/' );
		$told                                = $this->asked( 'de' );
		$this->assertSame( array( 'Roter Schuh', 'https://shop.example.com/?p=5' ), array( $told['title'], $told['canonicalUrl'] ) );
	}
}
