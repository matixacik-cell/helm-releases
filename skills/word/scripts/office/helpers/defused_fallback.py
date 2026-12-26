"""
Added by Helm (see skills/SOURCES.md): a standard-library stand-in for the `defusedxml`
package, used only when that package is not installed, so these scripts run on a computer
with plain Python.

Importing this module registers itself as `defusedxml`, with the calls the scripts make:
minidom.parse / parseString, ElementTree.parse / iterparse / ParseError and
common.DefusedXmlException. Like defusedxml with its default settings it refuses a document
that declares entities or points at an external entity, instead of expanding them (Office
files never contain either). The check is one extra pass with the plain expat parser; the
real parse is then the standard library's own, so results and errors are the usual ones.
"""

import io
import os
import sys
import types
import xml.dom.minidom as _minidom
import xml.etree.ElementTree as _ET
from xml.parsers import expat as _expat


class DefusedXmlException(ValueError):
    """What defusedxml raises for XML it refuses."""


class EntitiesForbidden(DefusedXmlException):
    pass


class ExternalReferenceForbidden(DefusedXmlException):
    pass


def _entity_decl(name, is_parameter_entity, value, base, sysid, pubid, notation_name):
    raise EntitiesForbidden(f"entity declaration {name!r} is not allowed")


def _unparsed_entity_decl(name, base, sysid, pubid, notation_name):
    raise EntitiesForbidden(f"entity declaration {name!r} is not allowed")


def _external_entity_ref(context, base, sysid, pubid):
    raise ExternalReferenceForbidden(f"external entity {sysid!r} is not allowed")


def _check(data) -> None:
    """Refuse entity declarations and external references. A syntax error is left for the real parser to report."""
    parser = _expat.ParserCreate()
    parser.EntityDeclHandler = _entity_decl
    parser.UnparsedEntityDeclHandler = _unparsed_entity_decl
    parser.ExternalEntityRefHandler = _external_entity_ref
    try:
        parser.Parse(data, True)
    except _expat.ExpatError:
        pass


def _read(source):
    """The bytes of a path or an open file."""
    if isinstance(source, (str, bytes, os.PathLike)):
        with open(source, "rb") as handle:
            return handle.read()
    return source.read()


def _stream(data):
    return io.StringIO(data) if isinstance(data, str) else io.BytesIO(data)


def _minidom_parse(file, parser=None, bufsize=None):
    data = _read(file)
    _check(data)
    return _minidom.parseString(data, parser)


def _minidom_parse_string(string, parser=None):
    _check(string)
    return _minidom.parseString(string, parser)


def _et_parse(source, parser=None):
    data = _read(source)
    _check(data)
    return _ET.parse(_stream(data), parser)


def _et_iterparse(source, events=None, parser=None):
    data = _read(source)
    _check(data)
    return _ET.iterparse(_stream(data), events)


def _et_fromstring(text, parser=None):
    _check(text)
    return _ET.fromstring(text, parser)


def _module(name: str, **members):
    module = types.ModuleType(name, "Helm's standard-library stand-in for defusedxml (office/helpers/defused_fallback.py).")
    module.__dict__.update(members)
    sys.modules[name] = module
    return module


def install() -> None:
    """Register the stand-in as `defusedxml`. Does nothing when the real package (or the stand-in) is already loaded."""
    if "defusedxml" in sys.modules:
        return
    errors = dict(DefusedXmlException=DefusedXmlException, EntitiesForbidden=EntitiesForbidden, ExternalReferenceForbidden=ExternalReferenceForbidden)
    common = _module("defusedxml.common", **errors)
    minidom = _module("defusedxml.minidom", parse=_minidom_parse, parseString=_minidom_parse_string)
    tree = _module(
        "defusedxml.ElementTree",
        parse=_et_parse,
        iterparse=_et_iterparse,
        fromstring=_et_fromstring,
        XML=_et_fromstring,
        tostring=_ET.tostring,
        ParseError=_ET.ParseError,
    )
    _module("defusedxml", common=common, minidom=minidom, ElementTree=tree, __path__=[], **errors)


install()
