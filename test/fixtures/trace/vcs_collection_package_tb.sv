// SPDX-License-Identifier: MPL-2.0

package collection_writer_pkg;
  timeunit 1ns;
  timeprecision 1ns;
  class base_writer;
    int values[];
    function new();
      values = new[1];
      values[0] = 1;
    endfunction
    function void inherited_write();
      values[0] = 2;
      values[0] = 3;
    endfunction
    virtual function void write_value();
      values[0] = 7;
      values[0] = 9;
    endfunction
  endclass
  class derived_writer extends base_writer;
    function new();
      super.new();
      values[0] = 20;
    endfunction
    virtual function void write_value();
      values[0] = 21;
      inherited_write();
      values[0] = 22;
    endfunction
  endclass
endpackage

module collection_package_child;
  timeunit 1ns;
  timeprecision 1ns;
  collection_writer_pkg::base_writer item;
  initial begin
    item = new();
    #4 item.inherited_write();
  end
endmodule

module collection_external_writer;
  timeunit 1ns;
  timeprecision 1ns;
  int index = 0;
  int result;
  int lookup[4][4];
  logic [7:0] packed_values = 8'hac;
  function automatic int write_parent_expression();
    $root.vcs_collection_package_tb.item.values[index] = 71;
    $root.vcs_collection_package_tb.item.values[index] = 72;
    return 3;
  endfunction
  function automatic int write_child_expression();
    $root.vcs_collection_package_tb.child[0].item.values[index] = 81;
    $root.vcs_collection_package_tb.child[0].item.values[index] = 82;
    return 4;
  endfunction
  function automatic bit write_condition();
    $root.vcs_collection_package_tb.item.values[index] = 91;
    $root.vcs_collection_package_tb.item.values[index] = 92;
    return 1;
  endfunction
  function automatic int write_outer_index();
    $root.vcs_collection_package_tb.item.values[index] = 101;
    $root.vcs_collection_package_tb.item.values[index] = 102;
    return 1;
  endfunction
  function automatic int write_inner_index();
    $root.vcs_collection_package_tb.child[0].item.values[index] = 111;
    $root.vcs_collection_package_tb.child[0].item.values[index] = 112;
    return 2;
  endfunction
  function automatic int write_lhs_index();
    $root.vcs_collection_package_tb.child[0].item.values[index] = 121;
    $root.vcs_collection_package_tb.child[0].item.values[index] = 122;
    return 1;
  endfunction
  function automatic int write_slice_base();
    $root.vcs_collection_package_tb.item.values[index] = 131;
    $root.vcs_collection_package_tb.item.values[index] = 132;
    return 3;
  endfunction
  task automatic mutate_leaf(ref int bound_value, input int seed);
    bound_value = seed;
    bound_value = seed + 1;
  endtask
  task automatic mutate_intermediate(input int start_value, ref int forwarded_value);
    mutate_leaf(forwarded_value, start_value);
  endtask
  task automatic mutate_alias(ref int bound_value, input int seed);
    mutate_intermediate(.forwarded_value(bound_value), .start_value(seed));
  endtask
  function automatic int mutate_ref_leaf(ref int cell_value, input int next_value);
    cell_value = next_value;
    cell_value = next_value + 1;
    return cell_value;
  endfunction
  function automatic int mutate_ref_in_expression(ref int bound_value, input int seed);
    int result_value;
    result_value = mutate_ref_leaf(bound_value, seed);
    return result_value;
  endfunction
  task automatic keep_result(int value);
    result = value;
  endtask
  task automatic write_collections();
    $root.vcs_collection_package_tb.item.values[index] = 31;
    $root.vcs_collection_package_tb.item.values[index] = 32;
    $root.vcs_collection_package_tb.child[0].item.values[index] <= 41;
    $root.vcs_collection_package_tb.child[0].item.values[index] <= 42;
  endtask
  initial begin
    #4 $root.vcs_collection_package_tb.item.inherited_write();
    #2 write_collections();
    #1 result = 1 + $signed(write_parent_expression());
    #1 keep_result(1 + write_child_expression());
    #1 if (write_condition()) result = result + 1;
    #1 result = lookup[write_outer_index()][write_inner_index()];
    #1 lookup[write_lhs_index()][0] = result;
    #1 result = int'(packed_values[write_slice_base() +: 2]);
    #1 mutate_alias($root.vcs_collection_package_tb.item.values[0], 141);
    #1 mutate_alias(.seed(151), .bound_value($root.vcs_collection_package_tb.child[0].item.values[0]));
    #1 result = 1 + mutate_ref_in_expression($root.vcs_collection_package_tb.item.values[0], 161);
  end
endmodule

module vcs_collection_package_tb;
  timeunit 1ns;
  timeprecision 1ns;
  collection_writer_pkg::base_writer item, other;
  collection_writer_pkg::derived_writer replacement;
  collection_package_child child[1:0]();
  collection_external_writer external_writer();
  initial begin
    item = new();
    other = new();
    #3;
    item.write_value();
    other.write_value();
    #2;
    replacement = new();
    item = replacement;
    item.write_value();
    #12 $finish;
  end
endmodule
