<?php
/**
 * A stand-in for the few OpenCart objects the wrappers touch, so the REAL
 * oc3/ and oc4/ controllers run in the unit tests. Only what they use is
 * here: the `setting` table and the config loaded from it, the registry, and
 * the order in which OpenCart's own module uninstall does things. The real
 * installs are in tests/integration.
 *
 * One OpenCart version per process (its constants are global), so
 * wrappers.php runs once per version and side.
 */

/** The `setting` table, and nothing else: every other statement finds no rows. */
final class MiniDb {
	/** @var array<int,array{store_id:int,code:string,key:string,value:string,serialized:int}> */
	public array $settings = [];

	public function escape($value) {
		return addslashes((string)$value);
	}

	public function countAffected() {
		return 0;
	}

	public function query($sql) {
		if (strpos($sql, '`oc_setting`') === false) {
			return (object)['num_rows' => 0, 'row' => [], 'rows' => []];
		}

		if (preg_match('/^INSERT INTO `oc_setting` SET (.*)$/s', $sql, $m)) {
			$row = array_map(fn ($values) => $values[0], self::pairs($m[1]));
			$this->settings[] = ['store_id' => (int)$row['store_id'], 'code' => $row['code'], 'key' => $row['key'], 'value' => $row['value'], 'serialized' => (int)$row['serialized']];

			return true;
		}

		[$head, $where] = array_pad(explode(' WHERE ', $sql, 2), 2, '');
		$conditions = self::pairs($where);
		$match = static function (array $row) use ($conditions): bool {
			foreach ($conditions as $column => $values) {
				if (!in_array((string)$row[$column], $values, true)) {
					return false;
				}
			}

			return true;
		};

		if (strpos($head, 'DELETE FROM') === 0) {
			$this->settings = array_values(array_filter($this->settings, fn ($row) => !$match($row)));

			return true;
		}

		if (preg_match('/^UPDATE `oc_setting` SET (.*)$/s', $head, $m)) {
			$set = array_map(fn ($values) => $values[0], self::pairs($m[1]));

			foreach ($this->settings as $i => $row) {
				$this->settings[$i] = $match($row) ? array_replace($row, $set) : $row;
			}

			return true;
		}

		$rows = array_values(array_filter($this->settings, $match));

		return (object)['num_rows' => count($rows), 'row' => $rows[0] ?? [], 'rows' => $rows];
	}

	/** `col` = 1, `col` = 'text' and `col` IN ('a', 'b') → col => values. */
	private static function pairs(string $sql): array {
		$literal = "(?:'(?:[^'\\\\]|\\\\.)*'|-?\\d+)";
		preg_match_all('/`(\w+)` (?:= (' . $literal . ')|IN \((' . $literal . '(?:, ?' . $literal . ')*)\))/s', $sql, $found, PREG_SET_ORDER);
		$out = [];

		foreach ($found as $f) {
			preg_match_all('/' . $literal . '/s', ($f[3] ?? '') !== '' ? $f[3] : $f[2], $values);
			$out[$f[1]] = array_map(fn ($v) => $v[0] === "'" ? stripslashes(substr($v, 1, -1)) : $v, $values[0]);
		}

		return $out;
	}

	/** Every key as OpenCart loads it for a store: store 0's rows first, the store's own over them. */
	public function configFor(int $storeId): array {
		$config = [];

		foreach (array_unique([0, $storeId]) as $id) {
			foreach ($this->settings as $row) {
				if ($row['store_id'] === $id) {
					$config[$row['key']] = $row['serialized'] ? json_decode($row['value'], true) : $row['value'];
				}
			}
		}

		return $config;
	}
}

final class MiniConfig {
	public array $data = [];

	public function get($key) {
		return $this->data[$key] ?? null;
	}

	public function set($key, $value) {
		$this->data[$key] = $value;
	}
}

final class MiniRegistry {
	public array $objects = [];

	public function get($key) {
		return $this->objects[$key] ?? null;
	}

	public function set($key, $value) {
		$this->objects[$key] = $value;
	}
}

/** Any OpenCart object whose calls only need to be accepted; `$calls` keeps them. */
final class MiniObject {
	public array $calls = [];
	private array $methods;

	public function __construct(array $methods = [], array $properties = []) {
		$this->methods = $methods;

		foreach ($properties as $name => $value) {
			$this->{$name} = $value;
		}
	}

	public function __call($name, $arguments) {
		$this->calls[] = [$name, $arguments];

		return isset($this->methods[$name]) ? ($this->methods[$name])(...$arguments) : null;
	}
}

abstract class MiniController {
	protected $registry;

	public function __construct($registry) {
		$this->registry = $registry;
	}

	public function __get($key) {
		return $this->registry->get($key);
	}
}

/** One shop: its tables, its config and one request to its real controller. */
final class MiniShop {
	public MiniDb $db;
	public MiniRegistry $registry;
	/** What the controller handed to its template. */
	public array $view = [];
	public string $output = '';
	private array $stores;

	/** @param array<int,array<string,mixed>> $stores rows of the `store` table (stores other than 0) */
	public function __construct(array $stores = []) {
		$this->db = new MiniDb();
		$this->stores = $stores;
	}

	/** A new request: config loaded from the table as it is now, as OpenCart does at startup. */
	public function request(int $storeId = 0, array $post = [], array $server = []): object {
		$config = new MiniConfig();
		$config->data = $this->db->configFor($storeId) + ['config_name' => 'Shop', 'config_language' => 'en-gb', 'config_store_id' => $storeId];
		$registry = $this->registry = new MiniRegistry();
		$registry->objects = [
			'db'       => $this->db,
			'config'   => $config,
			'request'  => new MiniObject([], ['get' => [], 'post' => $post + ['webyar_csrf' => 'form-token'], 'server' => $server + ['REQUEST_METHOD' => 'POST', 'HTTPS' => false]]),
			'session'  => new MiniObject(['getId' => fn () => 'session'], ['data' => ['user_token' => 'token', 'webyar_csrf' => 'form-token']]),
			'user'     => new MiniObject(['hasPermission' => fn () => true]),
			'document' => new MiniObject(),
			'url'      => new MiniObject(['link' => fn ($route, $args = '') => 'https://shop.example/admin/index.php?route=' . $route . '&amp;' . str_replace('&', '&amp;', $args)]),
			'response' => new MiniObject(['setOutput' => function ($output) { $this->output = (string)$output; }]),
			'load'     => new MiniObject(['view' => function ($route, $data = []) { $this->view = $data; return ''; }, 'controller' => fn () => '']),
			'model_setting_event' => new MiniObject(),
			'model_setting_store' => new MiniObject(['getStores' => fn () => $this->stores]),
		];
		$class = MINI_CONTROLLER;

		return new $class($registry);
	}

	/** @return array<string,mixed> the JSON a controller action answered */
	public function json(): array {
		return (array)json_decode($this->output, true);
	}

	/**
	 * Modules → Uninstall, in OpenCart's own order: its extension model first
	 * deletes the module's setting rows (code `module_<name>`), then its
	 * controller calls the module's uninstall().
	 */
	public function uninstallModule(string $name): void {
		$controller = $this->request();
		$this->db->query("DELETE FROM `oc_setting` WHERE `code` = 'module_" . $name . "'");
		$controller->uninstall();
	}
}

/** A Web Yar on loopback that answers the machine calls and remembers them. */
final class MiniWebYar {
	public string $url;
	private $process;
	private string $log;
	private string $refusals;

	public function __construct(string $dir) {
		$this->log = $dir . '/requests.log';
		$this->refusals = $dir . '/refusals.json';
		touch($this->log);
		file_put_contents($dir . '/router.php', '<?php
			$path = (string)parse_url($_SERVER["REQUEST_URI"], PHP_URL_PATH);
			$body = (string)file_get_contents("php://input");
			file_put_contents(' . var_export($this->log, true) . ', json_encode(["path" => $path, "headers" => array_change_key_case(getallheaders()), "body" => $body]) . "\n", FILE_APPEND);
			$answers = [
				"/api/commerce/pairing/register" => ["ok" => true],
				"/api/commerce/pairing/exchange" => ["installationId" => "inst-new", "installationSecret" => "new-secret", "connectionId" => "conn-new", "workspaceId" => "ws-new"],
				"/api/commerce/connection/disconnect" => ["ok" => true],
			];
			$refusals = is_file(' . var_export($this->refusals, true) . ') ? json_decode((string)file_get_contents(' . var_export($this->refusals, true) . '), true) : [];
			http_response_code(isset($refusals[$path]) ? 409 : (isset($answers[$path]) ? 200 : 404));
			header("Content-Type: application/json");
			echo json_encode(isset($refusals[$path]) ? ["error" => $refusals[$path]] : ($answers[$path] ?? ["error" => "not_found"]));
		');
		$free = stream_socket_server('tcp://127.0.0.1:0');
		$address = stream_socket_get_name($free, false);
		fclose($free);
		$this->url = 'http://' . $address;
		$this->process = proc_open([PHP_BINARY, '-S', $address, $dir . '/router.php'], [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']], $pipes);

		for ($i = 0; $i < 100; $i++) {
			$up = @stream_socket_client('tcp://' . $address, $code, $message, 1);

			if ($up) {
				fclose($up);

				return;
			}

			usleep(50000);
		}

		throw new RuntimeException('the loopback server did not start');
	}

	/** @param array<string,string> $errors path => the error it answers from now on; [] ends that */
	public function refuse(array $errors): void {
		file_put_contents($this->refusals, json_encode($errors));
	}

	/** @return array<int,array{path:string,headers:array<string,string>,body:string}> since the last call */
	public function requests(): array {
		$lines = file($this->log, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [];
		file_put_contents($this->log, '');

		return array_map(fn ($line) => json_decode($line, true), $lines);
	}

	public function stop(): void {
		proc_terminate($this->process);
		proc_close($this->process);
	}
}

/**
 * Lays out what a package has in place on a shop of `$major`, defines that
 * version's constants and loads its real `$side` controller.
 *
 * @return string a temporary folder for this process
 */
function mini_opencart(string $side, int $major, array $constants = []): string {
	$plugin = dirname(__DIR__, 2);
	$dir = sys_get_temp_dir() . '/wy-shop-' . bin2hex(random_bytes(4));
	$library = $major === 4 ? $dir . '/extension/webyar/system/library/webyar' : $dir . '/system/library/webyar';
	mkdir($library, 0777, true);
	mkdir($dir . '/storage', 0777, true);
	file_put_contents($library . '/autoload.php', '<?php require_once ' . var_export($plugin . '/core/autoload.php', true) . '; require_once ' . var_export($plugin . '/oc' . $major . '/Oc' . $major . 'Platform.php', true) . ';');

	foreach ($constants + [
		'VERSION'         => $major === 4 ? '4.1.0.4' : '3.0.5.1',
		'DB_PREFIX'       => 'oc_',
		'DB_DATABASE'     => 'shop',
		'DIR_APPLICATION' => $dir . '/' . $side . '/',
		'DIR_SYSTEM'      => $dir . '/system/',
		'DIR_EXTENSION'   => $dir . '/extension/',
		'DIR_STORAGE'     => $dir . '/storage/',
		'DIR_CACHE'       => $dir . '/storage/cache/',
	] as $name => $value) {
		define($name, $value);
	}

	if ($major === 4) {
		class_alias('MiniController', 'Opencart\System\Engine\Controller');
		define('MINI_CONTROLLER', 'Opencart\\' . ucfirst($side) . '\Controller\Extension\Webyar\Module\Webyar');
		require $plugin . '/oc4/' . $side . '/controller/module/webyar.php';
	} else {
		class_alias('MiniController', 'Controller');
		define('MINI_CONTROLLER', 'ControllerExtensionModuleWebyar');
		require $plugin . '/oc3/' . $side . '/controller/extension/module/webyar.php';
	}

	return $dir;
}

function mini_remove(string $dir): void {
	foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST) as $entry) {
		$entry->isDir() ? rmdir($entry->getPathname()) : unlink($entry->getPathname());
	}

	rmdir($dir);
}
