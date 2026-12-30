"""Makes shared-resources/video-editor/faces.bin from the YuNet face detector of OpenCV Zoo.

Needs `pip install onnx numpy`. Usage: python scripts/get-face-model.py face_detection_yunet_2023mar.onnx
https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet (MIT License)
"""
import hashlib
import sys

import numpy
import onnx
from onnx import numpy_helper

SHA256 = '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'

data = open(sys.argv[1], 'rb').read()
if hashlib.sha256(data).hexdigest() != SHA256:
    sys.exit('This is another version of the model')
graph = onnx.load_from_string(data).graph
weights = {item.name: numpy_helper.to_array(item) for item in graph.initializer}
convolutions = [node for node in graph.node if node.op_type == 'Conv']


def head(node):
    names = [name for name in node.input if name.startswith('bbox_head')]
    return names[0].split('.')[1] if names else ''


# The five points of a face are not used
wanted = [node for node in convolutions if not head(node)]
for name in ('multi_level_cls', 'multi_level_bbox', 'multi_level_obj'):
    wanted += [node for node in convolutions if head(node) == name]
# The neck goes from large to small in the network, and from small to large in our file
neck = wanted[23:29]
wanted[23:29] = neck[4:6] + neck[2:4] + neck[0:2]
parts = [weights[name].astype('<f4').ravel() for node in wanted for name in node.input[1:]]
numpy.concatenate(parts).tofile('shared-resources/video-editor/faces.bin')
print(len(wanted), 'layers')
