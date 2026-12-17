import importlib.util
from pathlib import Path
import tempfile
import unittest

script = Path(__file__).parent / "benchmark-local-vision.py"
spec = importlib.util.spec_from_file_location("benchmark_local_vision", script)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class BenchmarkTests(unittest.TestCase):
    def test_exact_wrong_and_hallucinated_fields(self):
        self.assertEqual(module.score({"a": "Red   Fox", "b": "2", "c": "3"},
                                      {"a": "Red Fox", "c": "9", "x": "0"}),
                         {"expected": 3, "exact": 1, "missing": 1, "unexpected": 1, "incorrect": 1})
        with self.assertRaises(ValueError):
            module.parse_fields('{"fields":[{"name":"a","value":"x"},{"name":"a","value":"y"}]}')

    def test_two_stages_share_the_same_bytes_without_emitting_text(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            image = directory / "tiny.png"
            image.write_bytes(b"test bytes")
            calls = []
            def request(payload):
                calls.append(payload)
                return {"response": '{"fields":[{"name":"ref","value":"A-1"}]}'}
            cases = [{"image": image.name, "id": "fixture", "expected": {"ref": "A-1"}, "noisyOcr": "A-l"}]
            report = module.benchmark("local-vision:fixture", cases, directory, request=request)
            self.assertEqual([row["stage"] for row in report], ["extract", "review"])
            self.assertEqual(calls[0]["images"], calls[1]["images"])
            self.assertNotIn("A-1", str(report))
            self.assertTrue(all(row["score"]["exact"] == 1 for row in report))
            with self.assertRaises(ValueError):
                module.benchmark("remote:30b-cloud", cases, directory, request=request)
            with self.assertRaises(ValueError):
                module.benchmark("local", [{**cases[0], "image": "../elsewhere.png"}], directory, request=request)

if __name__ == "__main__":
    unittest.main()
