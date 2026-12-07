// プラグインの manifest（manifestVersion 1）の JSON Schema。
// 値をそのまま置き、解釈は jsonSchemaSubset.ts が行う。Schema に語を足したら、解釈器にも足す
// （解釈器は知らない語で例外を投げるので、黙って読み飛ばされることは無い）。
// contributes.editor の中身と license の括弧の対応は、この Schema でなく registrationChecks.ts が見る。
import type { JsonSchema } from "./jsonSchemaSubset";

export const pluginManifestSchema: JsonSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Maplat plugin manifest",
  "description": "Manifest version 1. Unknown properties are allowed and must be preserved.",
  "type": "object",
  "additionalProperties": true,
  "required": [
    "manifestVersion",
    "id",
    "version",
    "name",
    "kind",
    "license"
  ],
  "properties": {
    "manifestVersion": {
      "const": 1
    },
    "id": {
      "type": "string",
      "description": "@scope/name. Compared case-insensitively. Double underscores, reserved Windows device names and parts ending in a dot are rejected.",
      "pattern": "^(?!.*__)@[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?/[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$",
      "not": {
        "pattern": "[@/](?:[Cc][Oo][Nn]|[Pp][Rr][Nn]|[Aa][Uu][Xx]|[Nn][Uu][Ll]|[Cc][Oo][Mm][1-9]|[Ll][Pp][Tt][1-9])(?:/|$)"
      }
    },
    "version": {
      "type": "string",
      "description": "Semantic Versioning 2.0.",
      "pattern": "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$"
    },
    "name": {
      "$ref": "#/$defs/localized"
    },
    "kind": {
      "enum": [
        "core",
        "ui",
        "editor"
      ]
    },
    "license": {
      "type": "string",
      "description": "SPDX license expression. Commercial licences use LicenseRef-<name>. Shown to people; hosts never branch on it.",
      "pattern": "^\\(*[A-Za-z0-9][A-Za-z0-9.+-]*\\)*(?: (?:AND|OR|WITH) \\(*[A-Za-z0-9][A-Za-z0-9.+-]*\\)*)*$"
    },
    "entry": {
      "type": "string",
      "minLength": 1
    },
    "requires": {
      "type": "object",
      "additionalProperties": true,
      "properties": {
        "host": {
          "type": "object",
          "description": "Host name to semver range.",
          "additionalProperties": {
            "type": "string",
            "minLength": 1
          }
        },
        "supports": {
          "type": "array",
          "description": "Feature names of the map element that the plugin needs.",
          "uniqueItems": true,
          "items": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9-]*(?::[a-z0-9-]+)*$"
          }
        }
      }
    },
    "permissions": {
      "type": "array",
      "description": "Shown to people. Never enforced.",
      "uniqueItems": true,
      "items": {
        "type": "string",
        "pattern": "^[a-z][a-z0-9-]*$"
      }
    },
    "capabilities": {
      "description": "Reserved for enforced permissions of editor code plugins. Not read yet."
    },
    "contributes": {
      "type": "object",
      "additionalProperties": true,
      "properties": {
        "element": {
          "type": "string",
          "description": "Local name of the custom element.",
          "pattern": "^[a-z][a-z0-9._]*-[a-z0-9._-]*$",
          "not": {
            "enum": [
              "maplat-app",
              "maplat-ui"
            ]
          }
        },
        "slots": {
          "type": "array",
          "minItems": 1,
          "uniqueItems": true,
          "items": {
            "enum": [
              "panel",
              "overlay"
            ]
          }
        },
        "commands": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": true,
            "required": [
              "id",
              "title",
              "action"
            ],
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9-]*$"
              },
              "title": {
                "$ref": "#/$defs/localized"
              },
              "icon": {
                "type": "string",
                "description": "A shared icon name, or a single-colour SVG as a data URL. The host paints it in its own colour.",
                "pattern": "^(?:[a-z][a-z0-9-]*|data:image/svg\\+xml[;,].+)$"
              },
              "places": {
                "type": "array",
                "minItems": 1,
                "uniqueItems": true,
                "items": {
                  "enum": [
                    "menu",
                    "toolbar"
                  ]
                }
              },
              "action": {
                "enum": [
                  "panel",
                  "call"
                ]
              },
              "toggle": {
                "type": "boolean"
              }
            }
          }
        },
        "iconSets": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": true,
            "required": [
              "setId",
              "icons"
            ],
            "properties": {
              "setId": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9-]*$"
              },
              "title": {
                "$ref": "#/$defs/localized"
              },
              "icons": {
                "type": "array",
                "minItems": 1,
                "items": {
                  "type": "object",
                  "additionalProperties": true,
                  "required": [
                    "id",
                    "ext"
                  ],
                  "properties": {
                    "id": {
                      "type": "string",
                      "pattern": "^[a-z0-9][a-z0-9-]*$"
                    },
                    "ext": {
                      "enum": [
                        "png",
                        "svg"
                      ]
                    }
                  }
                }
              }
            }
          }
        },
        "baseMaps": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object"
          }
        },
        "importers": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object"
          }
        },
        "editor": {
          "type": "object",
          "description": "Editor screen contributions. Only for kind editor. The editor's own validator checks what is inside.",
          "additionalProperties": true
        }
      }
    },
    "entitlement": {
      "type": "object",
      "description": "Which right is needed. How it is checked is up to the host.",
      "additionalProperties": true,
      "required": [
        "productId",
        "requiredEntitlement"
      ],
      "properties": {
        "productId": {
          "type": "string",
          "minLength": 1
        },
        "requiredEntitlement": {
          "type": "string",
          "minLength": 1
        }
      }
    },
    "integrity": {
      "type": "object",
      "additionalProperties": true,
      "properties": {
        "entry": {
          "$ref": "#/$defs/sri"
        },
        "files": {
          "type": "object",
          "description": "Relative path to hash. The manifest itself is not listed.",
          "additionalProperties": {
            "$ref": "#/$defs/sri"
          }
        }
      }
    }
  },
  "allOf": [
    {
      "if": {
        "required": [
          "kind"
        ],
        "properties": {
          "kind": {
            "enum": [
              "core",
              "ui"
            ]
          }
        }
      },
      "then": {
        "required": [
          "entry",
          "contributes"
        ],
        "not": {
          "required": [
            "entitlement"
          ]
        },
        "properties": {
          "entry": {
            "anyOf": [
              {
                "$ref": "#/$defs/relativePath"
              },
              {
                "type": "string",
                "pattern": "^https://"
              }
            ]
          },
          "contributes": {
            "required": [
              "element"
            ],
            "not": {
              "required": [
                "editor"
              ]
            }
          }
        }
      }
    },
    {
      "if": {
        "required": [
          "kind"
        ],
        "properties": {
          "kind": {
            "const": "core"
          }
        }
      },
      "then": {
        "properties": {
          "contributes": {
            "not": {
              "required": [
                "commands"
              ]
            },
            "properties": {
              "slots": {
                "items": {
                  "const": "overlay"
                }
              }
            }
          }
        }
      }
    },
    {
      "if": {
        "required": [
          "kind",
          "contributes"
        ],
        "properties": {
          "kind": {
            "const": "ui"
          },
          "contributes": {
            "required": [
              "commands"
            ],
            "properties": {
              "commands": {
                "not": {
                  "items": {
                    "not": {
                      "required": [
                        "action"
                      ],
                      "properties": {
                        "action": {
                          "const": "panel"
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      },
      "then": {
        "properties": {
          "contributes": {
            "required": [
              "slots"
            ]
          }
        }
      }
    },
    {
      "if": {
        "required": [
          "kind"
        ],
        "properties": {
          "kind": {
            "const": "ui"
          }
        }
      },
      "then": {
        "properties": {
          "contributes": {
            "properties": {
              "slots": {
                "items": {
                  "const": "panel"
                }
              }
            }
          }
        }
      }
    },
    {
      "if": {
        "required": [
          "kind"
        ],
        "properties": {
          "kind": {
            "const": "editor"
          }
        }
      },
      "then": {
        "properties": {
          "entry": {
            "$ref": "#/$defs/relativePath"
          }
        },
        "anyOf": [
          {
            "required": [
              "entry"
            ]
          },
          {
            "required": [
              "contributes"
            ],
            "properties": {
              "contributes": {
                "anyOf": [
                  {
                    "required": [
                      "iconSets"
                    ]
                  },
                  {
                    "required": [
                      "baseMaps"
                    ]
                  },
                  {
                    "required": [
                      "importers"
                    ]
                  },
                  {
                    "required": [
                      "editor"
                    ]
                  }
                ]
              }
            }
          }
        ]
      }
    }
  ],
  "$defs": {
    "localized": {
      "anyOf": [
        {
          "type": "string",
          "minLength": 1
        },
        {
          "type": "object",
          "minProperties": 1,
          "additionalProperties": {
            "type": "string"
          }
        }
      ]
    },
    "sri": {
      "type": "string",
      "pattern": "^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$"
    },
    "relativePath": {
      "type": "string",
      "description": "No scheme, no leading slash, no parent directory.",
      "pattern": "^(?![/\\\\])(?![A-Za-z][A-Za-z0-9+.-]*:)(?!.*(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)).+$"
    }
  }
};
