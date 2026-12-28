<?php
namespace WebYar\OpenCart;

/**
 * What Web Yar signs for the visitor's browser: a try at the cart for one
 * product of one store, for two minutes. `<payload>.<HMAC-SHA256>`, both
 * base64url, with the installation's secret, which only the store and Web Yar
 * hold. It names no visitor and decides nothing about the price, the stock or
 * the session: those are the store's own (Cart).
 */
final class CartAuthorization {
	/** Keeps it apart from a signed request, which uses the same secret. */
	private const PURPOSE = "shop-cart/1\n";
	private const LIFE = 120;
	private const SKEW = 120;

	/**
	 * @param array<int,string> $origins the store's own origins
	 * @return string|null null when it holds; else `not_allowed` or `expired`
	 */
	public static function refusal(string $token, string $secret, string $installationId, int $storeId, array $origins, string $productId, int $now): ?string {
		$payload = self::read($token, $secret);

		if ($payload === null || ($payload['v'] ?? null) !== 1
			|| $installationId === '' || ($payload['iid'] ?? null) !== $installationId
			|| ($payload['st'] ?? null) !== (string)$storeId
			|| !in_array($payload['org'] ?? null, $origins, true)
			|| $productId === '' || ($payload['pid'] ?? null) !== $productId
			|| !is_int($payload['iat'] ?? null) || !is_int($payload['exp'] ?? null)
			|| $payload['exp'] - $payload['iat'] > self::LIFE) {
			return 'not_allowed';
		}

		return $payload['iat'] - self::SKEW <= $now && $now <= $payload['exp'] + self::SKEW ? null : 'expired';
	}

	/** @return array<string,mixed>|null the payload, once the signature is right */
	private static function read(string $token, string $secret): ?array {
		$parts = explode('.', $token);

		if ($secret === '' || strlen($token) > 2000 || count($parts) !== 2) {
			return null;
		}

		if (!hash_equals(Crypto::base64url(hash_hmac('sha256', self::PURPOSE . $parts[0], $secret, true)), $parts[1])) {
			return null;
		}

		$payload = json_decode((string)Crypto::base64urlDecode($parts[0]), true);

		return is_array($payload) ? $payload : null;
	}
}
