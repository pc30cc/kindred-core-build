<?php
use PHPUnit\Framework\TestCase;

/** Every text the plugin shows exists in Persian and Turkish, with the same placeholders. */
final class TranslationsTest extends TestCase {

	/** @return string[] every literal handed to a gettext function, and the header WordPress translates */
	private function texts(): array {
		$root  = dirname( __DIR__, 2 );
		$files = array( $root . '/webyar-woocommerce.php' );
		foreach ( new RecursiveIteratorIterator( new RecursiveDirectoryIterator( $root . '/src', FilesystemIterator::SKIP_DOTS ) ) as $file ) {
			$files[] = (string) $file;
		}
		$texts = array();
		foreach ( $files as $file ) {
			preg_match_all( "/\\b(?:__|_e|esc_html__|esc_html_e|esc_attr__|esc_attr_e)\\(\\s*'((?:[^'\\\\]|\\\\.)*)'/", (string) file_get_contents( $file ), $found );
			$texts = array_merge( $texts, array_map( 'stripslashes', $found[1] ) );
		}
		preg_match_all( '/^ \* (?:Plugin Name|Description):\s+(.+)$/m', (string) file_get_contents( $files[0] ), $header );
		return array_values( array_unique( array_merge( $texts, $header[1] ) ) );
	}

	/** @return array<string,string> */
	private function catalogue( string $locale ): array {
		$po = (string) file_get_contents( dirname( __DIR__, 2 ) . "/languages/webyar-woocommerce-$locale.po" );
		preg_match_all( '/^msgid "(.+)"\nmsgstr "(.+)"$/m', $po, $m );
		return array_combine( array_map( 'stripcslashes', $m[1] ), array_map( 'stripcslashes', $m[2] ) );
	}

	/** @return array<int,array{0:string}> */
	public function locales(): array {
		return array( array( 'fa_IR' ), array( 'tr_TR' ) );
	}

	/** @dataProvider locales */
	public function test_every_text_is_translated( string $locale ): void {
		$catalogue = $this->catalogue( $locale );
		$texts     = $this->texts();
		$this->assertGreaterThan( 60, count( $texts ) );
		$this->assertSame( array(), array_values( array_diff( $texts, array_keys( $catalogue ) ) ), 'missing' );
		$this->assertSame( array(), array_values( array_diff( array_keys( $catalogue ), $texts ) ), 'no longer used' );
		$placeholders = static function ( string $text ): array {
			preg_match_all( '/%(?:\d\$)?[sd]/', $text, $m );
			sort( $m[0] );
			return $m[0];
		};
		foreach ( $catalogue as $text => $translation ) {
			$this->assertSame( $placeholders( $text ), $placeholders( $translation ), $text );
			$this->assertFileExists( dirname( __DIR__, 2 ) . "/languages/webyar-woocommerce-$locale.mo" );
		}
	}
}
