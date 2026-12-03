import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('transcribe',Path(__file__).with_name('transcribe.py'))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)

class CaptionsTest(unittest.TestCase):
    def test_offsets_trim_overlap_and_plain_text(self):
        value={'transcription':[{'offsets':{'from':0,'to':2500},'text':' <fala> '},{'offsets':{'from':2000,'to':5000},'text':'Outro trecho'}]}
        cues=module.cues_from_whisper(value,4)['cues']
        self.assertEqual(cues,[{'start':0,'end':2.5,'text':'<fala>'},{'start':2.5,'end':4,'text':'Outro trecho'}])
        with self.assertRaises(ValueError):module.cues_from_whisper({'transcription':[{'offsets':{'from':-1,'to':100},'text':'x'}]},4)
    def test_malformed_transcription_is_not_silence(self):
        with self.assertRaises(ValueError):module.cues_from_whisper({},4)
    def test_silent_video_does_not_require_model_and_cache_invalidates(self):
        with tempfile.TemporaryDirectory() as d:
            source=Path(d)/'video.mp4';source.write_bytes(b'fixture');output=Path(d)/'captions.json'
            with patch.object(module,'executable',return_value='/usr/bin/true'),patch.object(module,'run',return_value=json.dumps({'format':{'duration':'4'},'streams':[{'codec_type':'video'}]}).encode()):
                value=module.transcribe(source,output);self.assertEqual(value['cues'],[])
                self.assertEqual(output.stat().st_mode&0o777,0o600)
                stat=source.stat();source.write_bytes(b'changed');os.utime(source,ns=(stat.st_atime_ns,stat.st_mtime_ns));new=module.transcribe(source,output)
                self.assertNotEqual(value['source'],new['source'])
    def test_failure_preserves_old_output_and_original(self):
        with tempfile.TemporaryDirectory() as d:
            source=Path(d)/'video.mp4';source.write_bytes(b'original');output=Path(d)/'captions.json';output.write_text('prior')
            with patch.object(module,'executable',side_effect=ValueError('missing')):
                with self.assertRaises(ValueError):module.transcribe(source,output)
            self.assertEqual(output.read_text(),'prior');self.assertEqual(source.read_bytes(),b'original')

if __name__=='__main__':unittest.main()
