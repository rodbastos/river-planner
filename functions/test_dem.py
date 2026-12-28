import unittest
from unittest.mock import patch

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

import dem
from dem import _bilinear_sample, _path_pixels, first_three_pixels


def tiny_tile(data):
    mem = MemoryFile()
    tile = mem.open(
        driver="GTiff", width=5, height=5, count=1, dtype="float32",
        nodata=-9999, transform=from_origin(0, 0.005, 0.001, 0.001),
    )
    tile.write(np.array(data, dtype="float32"), 1)
    return mem, tile


class DemTest(unittest.TestCase):
    def test_centres_interpolation_and_edges(self):
        with MemoryFile() as mem, mem.open(
            driver="GTiff", width=3, height=2, count=1, dtype="float32",
            nodata=-9999, transform=from_origin(0, 2, 1, 1),
        ) as tile:
            tile.write(np.array([[100, 90, 80], [80, 70, -9999]], dtype="float32"), 1)
            self.assertEqual(_bilinear_sample(tile, 0.5, 1.5), 100)
            self.assertEqual(_bilinear_sample(tile, 1, 1), 85)
            self.assertEqual(_bilinear_sample(tile, 2.5, 1.5), 80)
            self.assertEqual(_bilinear_sample(tile, 1, 0.1), 75)
            self.assertEqual(_bilinear_sample(tile, 2, 1), 80)
            self.assertIsNone(_bilinear_sample(tile, 2.5, 0.5))
    def test_first_three_pixels_follows_the_traversed_cells(self):
        data = np.arange(25, dtype="float32").reshape(5, 5)
        mem, tile = tiny_tile(data)
        with mem, tile, patch.object(dem, "_open_tile", return_value=tile):
            # Diagonal crossing yields the corner-touching cells in order.
            path = [(0.0005, 0.0005), (0.0045, 0.0045)]
            self.assertEqual(first_three_pixels(path), [20, 16, 12])
            # A bend revisits cell (3, 0) without counting it twice.
            path = [(0.0005, 0.0005), (0.0005, 0.0025), (0.0015, 0.0025),
                    (0.0005, 0.0015)]
            self.assertEqual(first_three_pixels(path), [20, 15, 10])
            # Nodata on the path invalidates the side.
            tile.write(np.where(data == 16, -9999, data).astype("float32"), 1)
            self.assertIsNone(first_three_pixels([(0.0005, 0.0005), (0.0045, 0.0045)]))

    def test_first_three_pixels_needs_three_cells(self):
        data = np.arange(25, dtype="float32").reshape(5, 5)
        mem, tile = tiny_tile(data)
        with mem, tile, patch.object(dem, "_open_tile", return_value=tile):
            self.assertIsNone(first_three_pixels([(0.0005, 0.0005), (0.0012, 0.0005)]))
