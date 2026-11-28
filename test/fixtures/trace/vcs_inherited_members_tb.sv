// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
package types;
  class base;
    int base_only = 10;
    int shadow = 11;
    function new;
    endfunction
  endclass
  class middle extends base;
    int middle_only = 20;
    int shadow = 21;
    function new;
      super.new();
    endfunction
  endclass
  class leaf extends middle;
    int leaf_only = 30;
    int shadow = 31;
    function new;
      super.new();
    endfunction
  endclass
  class root;
    int root_value = 99;
    function new;
    endfunction
  endclass
endpackage

package original;
  class root;
    int root_value = 11;
    extern function new();
  endclass
  function root::new();
  endfunction
endpackage

package derived;
  class root;
    int root_value = 98;
    function new;
    endfunction
  endclass
  class cross_leaf extends /* qualified base */ original::root;
    int leaf_value = 33;
    function new;
      super.new();
    endfunction
  endclass
endpackage

package imported_base;
  import original::root;
  class imported_leaf extends root;
    int leaf_value = 34;
    function new();
      super.new();
    endfunction
  endclass
endpackage

package imported_wildcard;
  import derived::*;
  import original::*;
  import original::root;
  class imported_leaf extends root;
    int leaf_value = 35;
    function new();
      super.new();
    endfunction
  endclass
endpackage

package aliased_base;
  typedef original::root ancestor;
  class imported_leaf extends ancestor;
    int leaf_value = 36;
    function new();
      super.new();
    endfunction
  endclass
endpackage

`define INHERITED_PARENT original::root
package macro_base;
  class imported_leaf extends `INHERITED_PARENT;
    int leaf_value = 37;
    function new();
      super.new();
    endfunction
  endclass
endpackage
`undef INHERITED_PARENT

module inventory_tb;
  import types::*;
  base polymorphic;
  leaf concrete;
  original::root cross_handle;
  derived::cross_leaf cross_concrete;
  derived::root decoy;
  imported_base::imported_leaf imported_handle;
  imported_wildcard::imported_leaf wildcard_handle;
  aliased_base::imported_leaf aliased_handle;
  macro_base::imported_leaf macro_handle;
  initial begin
    #2 concrete = new;
    polymorphic = concrete;
    #1 concrete = null;
    #20 $finish;
  end
  initial begin
    #2 cross_concrete = new;
    cross_handle = cross_concrete;
    decoy = new;
    imported_handle = new;
    wildcard_handle = new;
    aliased_handle = new;
    macro_handle = new;
    #1 cross_concrete = null;
  end
endmodule
